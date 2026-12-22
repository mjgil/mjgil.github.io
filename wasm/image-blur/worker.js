let wasm = null;

self.addEventListener('message', async (event) => {
  const msg = event.data;
  try {
    if (msg.type === 'init') {
      const mod = await import(msg.wasmUrl);
      await mod.default();
      wasm = mod;
      self.postMessage({ type: 'ready', message: mod.ready_message() });
      return;
    }

    if (!wasm) {
      throw new Error('WASM worker not initialized.');
    }

    if (msg.type === 'blur') {
      const t0 = performance.now();
      const input = new Uint8Array(msg.rgba);
      const result = wasm.blur_rgba(input, msg.width, msg.height, msg.optionsJson);
      const out = new Uint8Array(result);
      const ms = performance.now() - t0;
      self.postMessage(
        { type: 'blur_ok', id: msg.id, rgba: out.buffer, width: msg.width, height: msg.height, ms },
        [out.buffer]
      );
      return;
    }

    if (msg.type === 'export') {
      const input = new Uint8Array(msg.rgba);
      const blurred = new Uint8Array(
        wasm.blur_rgba(input, msg.width, msg.height, msg.optionsJson)
      );
      if (msg.format === 'webp_lossy') {
        self.postMessage(
          { type: 'export_rgba', id: msg.id, rgba: blurred.buffer, width: msg.width, height: msg.height },
          [blurred.buffer]
        );
        return;
      }
      const rustFmt = msg.format === 'webp_lossless' ? 'webp' : msg.format;
      const encoded = new Uint8Array(
        wasm.encode_rgba(blurred, msg.width, msg.height, rustFmt, msg.quality)
      );
      self.postMessage(
        { type: 'export_ok', id: msg.id, bytes: encoded.buffer, format: msg.format },
        [encoded.buffer]
      );
    }
  } catch (err) {
    self.postMessage({
      type: 'error',
      id: msg.id,
      stage: msg.type,
      error: err?.message || String(err),
    });
  }
});
