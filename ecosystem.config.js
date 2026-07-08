module.exports = {
  apps: [
    {
      name: "salty-pumpkin-backend",
      script: "src/index.js",               // Entry point
      instances: 1,
      exec_mode: "fork",
      env: {
        NODE_ENV: "production",
      },
      env_development: {
        NODE_ENV: "development",
      },
      // Health check (optional)
      // listen_timeout: 5000,
      // kill_timeout: 5000,
    },
  ],
};