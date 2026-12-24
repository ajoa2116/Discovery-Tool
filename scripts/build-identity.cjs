const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
function buildIdentity(root=path.resolve(__dirname,'..')) {
  const version=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8')).version;
  const files=[];
  function walk(relative){for(const entry of fs.readdirSync(path.join(root,relative),{withFileTypes:true})){const name=relative+'/'+entry.name;if(name==='src/test')continue;if(entry.isDirectory())walk(name);else if(entry.isFile())files.push(name);}}
  for(const dir of ['src','scripts'])if(fs.existsSync(path.join(root,dir)))walk(dir);
  for(const name of ['package.json','package-lock.json','index.html','vite.config.ts','tsconfig.json','tailwind.config.js','postcss.config.js'])if(fs.existsSync(path.join(root,name)))files.push(name);
  const hash=crypto.createHash('sha256');for(const file of files.sort()){hash.update(file+'\0');hash.update(fs.readFileSync(path.join(root,file)));hash.update('\0');}
  let commit=null,dirty=null;
  try{const candidate=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();if(/^[a-f0-9]{40}$/.test(candidate)){commit=candidate;dirty=Boolean(execFileSync('git',['status','--porcelain','--untracked-files=no'],{cwd:root,encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim());const tracked=new Set(execFileSync('git',['ls-files','-z'],{cwd:root,encoding:'utf8',stdio:['ignore','pipe','ignore']}).split('\0'));dirty=dirty||files.some(file=>!tracked.has(file));}}catch{}
  return {version,commit,dirty,sourceDigest:hash.digest('hex')};
}
module.exports={buildIdentity};


function decodeAssetAttribute(value) {
  const named = { amp: '&', apos: "'", gt: '>', lt: '<', quot: '"' };
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|apos|gt|lt|quot);/gi, (_, entity) => {
    if (entity[0] !== '#') return named[entity.toLowerCase()];
    const hex = entity[1].toLowerCase() === 'x';
    const code = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
      ? String.fromCodePoint(code) : '\ufffd';
  });
}

function srcsetReferences(input) {
  const urls = [];
  while (input) {
    input = input.replace(/^[\s,]+/, '');
    const url = /^\S+/.exec(input)?.[0];
    if (!url) break;
    input = input.slice(url.length);
    urls.push(url.replace(/,+$/, ''));
    if (!url.endsWith(',')) input = input.replace(/^[^,]*(?:,|$)/, '');
  }
  return urls;
}

function isEmittedFile(dist, asset, stat = fs.lstatSync) {
  let current = dist;
  const segments = asset.split('/');
  for (const [index, segment] of segments.entries()) {
    current = path.join(current, segment);
    const entry = stat(current, { throwIfNoEntry: false });
    if (!entry || (index === segments.length - 1 ? !entry.isFile() : !entry.isDirectory())) return false;
  }
  return true;
}


// Check the static resource attributes emitted in dist/index.html.
function missingHtmlAssets(html, isFile) {
  const origin = 'https://build.invalid';
  const missing = new Set();
  const linkTypes = new Set(['stylesheet', 'icon', 'apple-touch-icon', 'mask-icon', 'preload', 'modulepreload', 'prefetch', 'manifest']);
  const sourceTags = new Set(['script', 'img', 'source', 'audio', 'video', 'track', 'embed', 'input']);
  const tags = /<!--[\s\S]*?-->|<(script|style|textarea|title)(?=[\s/>])((?:"[^"]*"|'[^']*'|[^"'<>])*)>[\s\S]*?<\/\1\s*>|<([a-z][\w:-]*)\b((?:"[^"]*"|'[^']*'|[^"'<>])*)>/gi;
  for (const [, rawTag, rawAttributes, tag, attributes] of html.matchAll(tags)) {
    if (!rawTag && !tag) continue;
    const name = (rawTag ?? tag).toLowerCase();
    const attrs = new Map();
    for (const [, key, doubleQuoted, singleQuoted, bare] of (rawAttributes ?? attributes).matchAll(/\s+([^\s=/<>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/g)) {
      const normalized = key.toLowerCase();
      if (!attrs.has(normalized)) attrs.set(normalized, decodeAssetAttribute(doubleQuoted ?? singleQuoted ?? bare ?? ''));
    }
    const values = [];
    if (sourceTags.has(name)) values.push(attrs.get('src'));
    if (name === 'img' || name === 'source') values.push(...srcsetReferences(attrs.get('srcset')));
    if (name === 'video') values.push(attrs.get('poster'));
    if (name === 'object') values.push(attrs.get('data'));
    if (name === 'link' && (attrs.get('rel') ?? '').toLowerCase().split(/\s+/).some(rel => linkTypes.has(rel))) {
      values.push(attrs.get('href'));
      if ((attrs.get('as') ?? '').toLowerCase() === 'image') values.push(...srcsetReferences(attrs.get('imagesrcset')));
    }
    for (const value of values) {
      const ref = value?.trim();
      if (!ref || /^(?:#|\/\/|[a-z][a-z\d+.-]*:)/i.test(ref)) continue;
      let asset;
      try {
        const url = new URL(ref, origin);
        if (url.origin === origin) asset = decodeURIComponent(url.pathname).slice(1);
      } catch {
        // An invalid local reference cannot identify an emitted file.
      }
      if (!asset || asset.split('/').some(part => !part || part === '.' || part === '..') ||
          /[\\:\0]/.test(asset) || !isFile(asset)) missing.add(ref);
    }
  }
  return [...missing];
}

if (require.main === module) {
  const root = path.resolve(__dirname, '..');
  const dist = path.join(root, 'dist');
  if (!fs.lstatSync(dist).isDirectory()) throw new Error('Expected an emitted dist directory');
  const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
  const missing = missingHtmlAssets(html, asset => isEmittedFile(dist, asset));
  if (missing.length) throw new Error('Missing local assets referenced by dist/index.html: ' + missing.join(', '));

  fs.writeFileSync(path.join(dist, 'build-info.json'), JSON.stringify(buildIdentity(root), null, 2) + '\n');
  console.log('Deterministic build identity written to dist/build-info.json');
}
