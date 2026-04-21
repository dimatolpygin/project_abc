import { Dispatcher, ProxyAgent, Agent, setGlobalDispatcher } from 'undici';

class RoutingDispatcher extends Dispatcher {
  private proxy: ProxyAgent;
  private direct: Agent;

  constructor(httpProxyUrl: string) {
    super();
    this.proxy = new ProxyAgent(httpProxyUrl);
    this.direct = new Agent();
  }

  dispatch(options: Dispatcher.DispatchOptions, handler: Dispatcher.DispatchHandler): boolean {
    const host = new URL(options.origin!.toString()).hostname;
    return (host === 'localhost' || host === '127.0.0.1')
      ? this.direct.dispatch(options, handler)
      : this.proxy.dispatch(options, handler);
  }
}

export function setupGlobalProxy(httpProxyUrl: string): void {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  setGlobalDispatcher(new RoutingDispatcher(httpProxyUrl) as any);
}
