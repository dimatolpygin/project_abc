module.exports = {
  apps: [
    {
      name: 'bot',
      script: 'dist/bot/index.js',
      env: { NODE_ENV: 'production' },
    },
    {
      name: 'prepare-worker',
      script: 'dist/worker/prepare.js',
      env: { NODE_ENV: 'production' },
    },
    {
      name: 'download-worker',
      script: 'dist/worker/index.js',
      env: { NODE_ENV: 'production' },
    },
  ],
}
