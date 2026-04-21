import { Dispatcher, ProxyAgent, Agent, setGlobalDispatcher } from 'undici';

class RoutingDispatcher extends Dispatcher {
  private proxy: ProxyAgent;
  private direct: Agent;

  constructor(httpProxyUrl: string) {
    super();
    this.proxy = new ProxyAgent(httpProxyUrl);
    this.direct = new Agent();
  }

  dispatch(options: Dispatcher.DispatchOptions, handler: Dispatcher.DispatchHandlers): boolean {
    const host = new URL(options.origin!.toString()).hostname;
    return (host === 'localhost' || host === '127.0.0.1')
      ? this.direct.dispatch(options, handler)
      : this.proxy.dispatch(options, handler);
  }

  async close(): Promise<void> {
    await Promise.all([this.proxy.close(), this.direct.close()]);
  }

  async destroy(err?: Error): Promise<void> {
    await Promise.all([this.proxy.destroy(err), this.direct.destroy(err)]);
  }
}

export function setupGlobalProxy(httpProxyUrl: string): void {
  setGlobalDispatcher(new RoutingDispatcher(httpProxyUrl));
}
