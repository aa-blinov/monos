class MonosAsrResampler extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;
    this.t = 0;
    this.prevRaw = 0;
    this.prevFiltered = 0;
    this.buffer = [];
  }

  process(inputs) {
    const ch = inputs[0]?.[0];
    if (!ch || ch.length === 0) return true;
    const r = this.ratio;
    const n = ch.length;
    const filtered = new Float32Array(n);
    for (let j = 0; j < n; j += 1) {
      const a = j > 0 ? ch[j - 1] : this.prevRaw;
      const b = ch[j];
      const d = j + 1 < n ? ch[j + 1] : ch[j];
      filtered[j] = r >= 2 ? (a + b + d) / 3 : b;
    }
    let t = this.t;
    while (t < n - 1) {
      const k = Math.floor(t);
      const frac = t - k;
      const a = k < 0 ? this.prevFiltered : filtered[k];
      this.buffer.push(a + (filtered[k + 1] - a) * frac);
      t += r;
    }
    this.t = t - n;
    this.prevRaw = ch[n - 1];
    this.prevFiltered = filtered[n - 1];
    if (this.buffer.length >= 640) {
      const out = Float32Array.from(this.buffer);
      this.buffer = [];
      this.port.postMessage(out, [out.buffer]);
    }
    return true;
  }
}

registerProcessor('monos-asr-resampler', MonosAsrResampler);
