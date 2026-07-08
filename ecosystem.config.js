module.exports = {
  apps: [
    {
      name: "salty-pumpkin-backend",
      script: "index.js",
      instances: 1,
      exec_mode: "fork",
      env: {
        NODE_ENV: "production",
      },
    },
  ],
};