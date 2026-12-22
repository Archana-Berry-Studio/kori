"use kori:seal";
const cfg = { host: "localhost", port: 8080, tls: false };
cfg.port = 9090;
console.log("config", cfg.host, cfg.port, Object.isSealed(cfg));
