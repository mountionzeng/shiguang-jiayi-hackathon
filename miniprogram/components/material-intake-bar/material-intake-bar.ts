Component({
  properties: {
    label: { type: String, value: "外部素材" },
    recording: { type: Boolean, value: false },
    disabled: { type: Boolean, value: false },
  },
  methods: {
    onPaste() { if (!this.data.disabled) this.triggerEvent("paste"); },
    onAudio() { if (!this.data.disabled || this.data.recording) this.triggerEvent("audio"); },
    onPhoto() { if (!this.data.disabled) this.triggerEvent("photo"); },
    onFile() { if (!this.data.disabled) this.triggerEvent("file"); },
  },
});
