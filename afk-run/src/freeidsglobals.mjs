const ECMASCRIPT = [
  "Array", "ArrayBuffer", "Atomics", "BigInt", "BigInt64Array", "BigUint64Array", "Boolean", "DataView", "Date", "Error", "EvalError",
  "FinalizationRegistry", "Float32Array", "Float64Array", "Function", "Infinity", "Int16Array", "Int32Array", "Int8Array", "Intl", "Iterator",
  "JSON", "Map", "Math", "NaN", "Number", "Object", "Promise", "Proxy", "RangeError", "ReferenceError", "Reflect", "RegExp", "Set",
  "SharedArrayBuffer", "String", "Symbol", "SyntaxError", "TypeError", "URIError", "Uint16Array", "Uint32Array", "Uint8Array",
  "Uint8ClampedArray", "WeakMap", "WeakRef", "WeakSet", "AggregateError", "decodeURI", "decodeURIComponent", "encodeURI",
  "encodeURIComponent", "escape", "eval", "globalThis", "isFinite", "isNaN", "parseFloat", "parseInt", "undefined", "unescape",
  "WebAssembly",
];

const NODE = [
  "AbortController", "AbortSignal", "Blob", "Buffer", "BroadcastChannel", "ByteLengthQueuingStrategy", "CompressionStream",
  "CountQueuingStrategy", "CustomEvent", "DOMException", "DecompressionStream", "Event", "EventTarget", "File", "FormData", "Headers",
  "MessageChannel", "MessageEvent", "MessagePort", "Navigator", "Performance", "PerformanceEntry", "PerformanceMark",
  "PerformanceMeasure", "PerformanceObserver", "ReadableStream", "Request", "Response", "TextDecoder", "TextDecoderStream",
  "TextEncoder", "TextEncoderStream", "TransformStream", "URL", "URLSearchParams", "WebSocket", "WritableStream", "atob", "btoa",
  "clearImmediate", "clearInterval", "clearTimeout", "console", "fetch", "navigator", "performance", "process", "queueMicrotask",
  "setImmediate", "setInterval", "setTimeout", "structuredClone",
];

export const KNOWN_GLOBALS = new Set([...ECMASCRIPT, ...NODE]);
