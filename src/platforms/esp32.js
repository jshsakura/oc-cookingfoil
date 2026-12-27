// ESP32 devices (e.g. ESP32-S3 round AMOLED, ESP32-P4): homebrew-only platform
// carrying WASM-4 cartridges (.wasm) and chip/board-scoped firmware images (.bin).
export default {
  id: "esp32",
  titleId: null,
  clientBuild: null,
  backupKinds: [],
  titledKinds: [],
  secretKinds: [],
  isSecretPath: () => false,
};
