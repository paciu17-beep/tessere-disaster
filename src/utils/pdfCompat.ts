function defineNonEnumerable(
  target: object,
  key: string | symbol,
  value: unknown
): void {
  if (Object.prototype.hasOwnProperty.call(target, key)) return;
  try {
    Object.defineProperty(target, key, {
      value,
      writable: true,
      configurable: true,
      enumerable: false,
    });
  } catch {
    // Ignore non-configurable targets
  }
}

function cloneValue(
  input: unknown,
  seen = new WeakMap<object, unknown>()
): unknown {
  if (input === null || typeof input !== 'object') {
    return input;
  }
  if (seen.has(input)) {
    return seen.get(input);
  }
  if (input instanceof Date) {
    return new Date(input.getTime());
  }
  if (input instanceof RegExp) {
    return new RegExp(input.source, input.flags);
  }
  if (input instanceof ArrayBuffer) {
    return input.slice(0);
  }
  if (ArrayBuffer.isView(input)) {
    if (input instanceof DataView) {
      return new DataView(
        input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength)
      );
    }
    const TypedCtor = input.constructor as {
      new (arr: ArrayBufferView): ArrayBufferView;
    };
    if (typeof TypedCtor === 'function') {
      return new TypedCtor(input);
    }
  }
  if (Array.isArray(input)) {
    const arr: unknown[] = [];
    seen.set(input, arr);
    for (let i = 0; i < input.length; i++) {
      arr[i] = cloneValue(input[i], seen);
    }
    return arr;
  }
  if (input instanceof Map) {
    const out = new Map<unknown, unknown>();
    seen.set(input, out);
    input.forEach((v, k) => {
      out.set(cloneValue(k, seen), cloneValue(v, seen));
    });
    return out;
  }
  if (input instanceof Set) {
    const out = new Set<unknown>();
    seen.set(input, out);
    input.forEach((v) => {
      out.add(cloneValue(v, seen));
    });
    return out;
  }
  const obj: Record<string, unknown> = {};
  seen.set(input, obj);
  for (const key of Object.keys(input)) {
    obj[key] = cloneValue((input as Record<string, unknown>)[key], seen);
  }
  return obj;
}

export function installPdfCompat(): void {
  if (!('hasOwn' in Object)) {
    defineNonEnumerable(
      Object,
      'hasOwn',
      (obj: object, prop: PropertyKey): boolean =>
        Object.prototype.hasOwnProperty.call(Object(obj), prop)
    );
  }

  if (!('at' in Array.prototype)) {
    defineNonEnumerable(
      Array.prototype,
      'at',
      function <T>(this: T[], index: number): T | undefined {
        const len = this.length >>> 0;
        const n = Math.trunc(Number(index)) || 0;
        const k = n >= 0 ? n : len + n;
        return k < 0 || k >= len ? undefined : this[k];
      }
    );
  }

  const typedArrayProtos = [
    typeof Int8Array !== 'undefined' ? Int8Array.prototype : null,
    typeof Uint8Array !== 'undefined' ? Uint8Array.prototype : null,
    typeof Uint8ClampedArray !== 'undefined' ? Uint8ClampedArray.prototype : null,
    typeof Int16Array !== 'undefined' ? Int16Array.prototype : null,
    typeof Uint16Array !== 'undefined' ? Uint16Array.prototype : null,
    typeof Int32Array !== 'undefined' ? Int32Array.prototype : null,
    typeof Uint32Array !== 'undefined' ? Uint32Array.prototype : null,
    typeof Float32Array !== 'undefined' ? Float32Array.prototype : null,
    typeof Float64Array !== 'undefined' ? Float64Array.prototype : null,
  ];
  for (const proto of typedArrayProtos) {
    if (proto && !('at' in proto)) {
      defineNonEnumerable(
        proto,
        'at',
        function (this: ArrayLike<number>, index: number): number | undefined {
          const len = this.length >>> 0;
          const n = Math.trunc(Number(index)) || 0;
          const k = n >= 0 ? n : len + n;
          return k < 0 || k >= len ? undefined : this[k];
        }
      );
    }
  }

  if (!('findLast' in Array.prototype)) {
    defineNonEnumerable(
      Array.prototype,
      'findLast',
      function <T>(
        this: T[],
        predicate: (value: T, index: number, array: T[]) => boolean,
        thisArg?: unknown
      ): T | undefined {
        for (let i = this.length - 1; i >= 0; i--) {
          if (predicate.call(thisArg, this[i], i, this)) {
            return this[i];
          }
        }
        return undefined;
      }
    );
  }

  if (!('findLastIndex' in Array.prototype)) {
    defineNonEnumerable(
      Array.prototype,
      'findLastIndex',
      function <T>(
        this: T[],
        predicate: (value: T, index: number, array: T[]) => boolean,
        thisArg?: unknown
      ): number {
        for (let i = this.length - 1; i >= 0; i--) {
          if (predicate.call(thisArg, this[i], i, this)) {
            return i;
          }
        }
        return -1;
      }
    );
  }

  if (!('toReversed' in Array.prototype)) {
    defineNonEnumerable(
      Array.prototype,
      'toReversed',
      function <T>(this: T[]): T[] {
        return Array.from(this).reverse();
      }
    );
  }

  if (!('toSorted' in Array.prototype)) {
    defineNonEnumerable(
      Array.prototype,
      'toSorted',
      function <T>(this: T[], compareFn?: (a: T, b: T) => number): T[] {
        return Array.from(this).sort(compareFn);
      }
    );
  }

  if (!('toSpliced' in Array.prototype)) {
    defineNonEnumerable(
      Array.prototype,
      'toSpliced',
      function <T>(
        this: T[],
        start: number,
        deleteCount?: number,
        ...items: T[]
      ): T[] {
        const copy = Array.from(this);
        if (deleteCount === undefined && items.length === 0) {
          copy.splice(start);
        } else {
          copy.splice(start, deleteCount ?? 0, ...items);
        }
        return copy;
      }
    );
  }

  if (!('with' in Array.prototype)) {
    defineNonEnumerable(
      Array.prototype,
      'with',
      function <T>(this: T[], index: number, value: T): T[] {
        const len = this.length >>> 0;
        const n = Math.trunc(Number(index)) || 0;
        const actualIndex = n < 0 ? len + n : n;
        if (actualIndex < 0 || actualIndex >= len) {
          throw new RangeError('Invalid index');
        }
        const copy = Array.from(this);
        copy[actualIndex] = value;
        return copy;
      }
    );
  }

  if (typeof Promise !== 'undefined' && !('withResolvers' in Promise)) {
    defineNonEnumerable(Promise, 'withResolvers', function <T>() {
      let resolve!: (value: T | PromiseLike<T>) => void;
      let reject!: (reason?: unknown) => void;
      const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    });
  }

  if (typeof Promise !== 'undefined' && !('try' in Promise)) {
    defineNonEnumerable(
      Promise,
      'try',
      function <T, Args extends unknown[]>(
        callback: (...args: Args) => T | PromiseLike<T>,
        ...args: Args
      ): Promise<T> {
        return new Promise<T>((resolve) => {
          resolve(callback(...args));
        });
      }
    );
  }

  if (typeof URL !== 'undefined' && !('parse' in URL)) {
    defineNonEnumerable(URL, 'parse', function (url: string, base?: string) {
      try {
        return base !== undefined ? new URL(url, base) : new URL(url);
      } catch {
        return null;
      }
    });
  }

  if (typeof AbortSignal !== 'undefined' && !('any' in AbortSignal)) {
    defineNonEnumerable(
      AbortSignal,
      'any',
      function (signals: Iterable<AbortSignal>): AbortSignal {
        const controller = new AbortController();
        for (const sig of signals) {
          if (sig.aborted) {
            controller.abort((sig as { reason?: unknown }).reason);
            return controller.signal;
          }
          sig.addEventListener(
            'abort',
            () => {
              if (!controller.signal.aborted) {
                controller.abort((sig as { reason?: unknown }).reason);
              }
            },
            { once: true }
          );
        }
        return controller.signal;
      }
    );
  }

  if (typeof Map !== 'undefined' && !('getOrInsert' in Map.prototype)) {
    defineNonEnumerable(
      Map.prototype,
      'getOrInsert',
      function <K, V>(this: Map<K, V>, key: K, defaultValue: V): V {
        if (this.has(key)) {
          return this.get(key) as V;
        }
        this.set(key, defaultValue);
        return defaultValue;
      }
    );
  }

  if (
    typeof Map !== 'undefined' &&
    !('getOrInsertComputed' in Map.prototype)
  ) {
    defineNonEnumerable(
      Map.prototype,
      'getOrInsertComputed',
      function <K, V>(
        this: Map<K, V>,
        key: K,
        callbackfn: (key: K) => V
      ): V {
        if (this.has(key)) {
          return this.get(key) as V;
        }
        const value = callbackfn(key);
        this.set(key, value);
        return value;
      }
    );
  }

  if (typeof Math !== 'undefined' && !('sumPrecise' in Math)) {
    defineNonEnumerable(Math, 'sumPrecise', function (items: Iterable<number>): number {
      let sum = 0;
      for (const value of items) {
        sum += Number(value);
      }
      return sum;
    });
  }

  if (typeof globalThis.structuredClone !== 'function') {
    defineNonEnumerable(globalThis, 'structuredClone', function <T>(val: T): T {
      return cloneValue(val) as T;
    });
  }
}

// Install polyfills immediately upon module evaluation (before PDF.js runs)
installPdfCompat();

export function isLegacyWindowsOrBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  // Windows 7 is "Windows NT 6.1" (Vista/8/8.1 are 6.0/6.2/6.3)
  if (/Windows NT 6\.[0123]/i.test(ua)) {
    return true;
  }
  const chromeMatch = ua.match(/(?:Chrome|CriOS|Edg)\/(\d+)/);
  if (chromeMatch) {
    const major = Number(chromeMatch[1]);
    if (Number.isFinite(major) && major > 0 && major < 120) {
      return true;
    }
  }
  const firefoxMatch = ua.match(/Firefox\/(\d+)/);
  if (firefoxMatch) {
    const major = Number(firefoxMatch[1]);
    if (Number.isFinite(major) && major > 0 && major < 126) {
      return true;
    }
  }
  return false;
}

let mainThreadWorkerLoaded = false;

export async function ensureMainThreadPdfWorker(): Promise<void> {
  installPdfCompat();
  if (
    mainThreadWorkerLoaded &&
    (globalThis as { pdfjsWorker?: { WorkerMessageHandler?: unknown } })
      .pdfjsWorker?.WorkerMessageHandler
  ) {
    return;
  }
  const workerMod = await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
  (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = workerMod;
  mainThreadWorkerLoaded = true;
}

export async function readFileAsUint8Array(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === 'function') {
    try {
      const buffer = await file.arrayBuffer();
      return new Uint8Array(buffer);
    } catch {
      // Fall through to FileReader on browsers where arrayBuffer() fails
    }
  }

  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(new Uint8Array(reader.result));
      } else {
        reject(new Error('Lettura file PDF non riuscita.'));
      }
    };
    reader.onerror = () => {
      reject(reader.error || new Error('Impossibile leggere il file dal disco.'));
    };
    reader.readAsArrayBuffer(file);
  });
}
