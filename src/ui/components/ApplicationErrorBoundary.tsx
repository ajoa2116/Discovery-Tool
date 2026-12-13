import React from 'react';

export class ApplicationErrorBoundary extends React.Component<React.PropsWithChildren, {failed:boolean}> {
  state = {failed:false};
  private reference = `UI-${(globalThis.crypto?.randomUUID?.() ?? (Date.now().toString(36) + '-' + Math.random().toString(36).slice(2)))}`;
  static getDerivedStateFromError() { return {failed:true}; }
  componentDidCatch() { console.error(`UI render failure. Reference: ${this.reference}`); }
  render() {
    if (!this.state.failed) return this.props.children;
    return <main role="alert" className="m-8 rounded border p-6"><h1>The interface encountered a problem.</h1><p>Please reload the interface. If the problem happens again, include this reference in your support report.</p><p>{this.reference}</p><button className="mt-3 rounded border px-4 py-2" onClick={() => window.location.reload()}>Reload Interface</button></main>;
  }
}
