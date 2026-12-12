class VoiceCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.phase = 0; this.sum = 0; this.count = 0; this.frame = [];
  }
  process(inputs) {
    const channels = inputs[0];
    if (!channels?.length) return true;
    for (let i = 0; i < channels[0].length; i++) {
      let value = 0;
      for (const channel of channels) value += channel[i] / channels.length;
      this.sum += value; this.count++;
      this.phase += 16000;
      if (this.phase >= sampleRate) {
        this.phase -= sampleRate;
        const v = Math.max(-1, Math.min(1, this.sum / this.count));
        this.frame.push(Math.round(v * (v < 0 ? 32768 : 32767)));
        this.sum = 0; this.count = 0;
        if (this.frame.length === 320) {
          const bytes = new ArrayBuffer(640), view = new DataView(bytes);
          this.frame.forEach((n, j) => view.setInt16(j * 2, n, true));
          this.port.postMessage(bytes, [bytes]); this.frame = [];
        }
      }
    }
    return true;
  }
}
registerProcessor('voice-capture', VoiceCapture);
