// Imported first so .env is applied before telemetry reads its endpoint.
// Real environment variables win over .env values.
try {
  process.loadEnvFile('.env');
} catch (error) {
  if (error?.code !== 'ENOENT') {
    // The original error can contain file contents or credentials.
    const hint = error?.code === 'EACCES' || error?.code === 'EPERM'
      ? 'Check file permissions.'
      : 'Check that .env is a readable file.';
    console.warn('Could not load .env. Using the shell environment. ' + hint);
  }
}
