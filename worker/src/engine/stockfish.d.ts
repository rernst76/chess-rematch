/** The part of the Emscripten module the Worker uses. */
export interface StockfishModule {
  ccall(name: 'command', returnType: null, argTypes: ['string'], args: [string], options: { async: boolean }): unknown;
  _isReady?: () => number;
}
export default function factory(options: {
  listener: (line: string) => void;
  locateFile: (file: string) => string;
  instantiateWasm: (imports: WebAssembly.Imports, done: (instance: WebAssembly.Instance) => void) => object;
}): Promise<unknown>;
