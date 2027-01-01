import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import { LoggerProvider } from '@opentelemetry/sdk-logs';
import { MeterProvider } from '@opentelemetry/sdk-metrics';

test('host traces, metrics and logs use the version of the installed package', async (t) => {
  // Stay under this checkout so the fixture resolves the installed dependencies.
  const root = await mkdtemp(fileURLToPath(new URL('../.telemetry-test-', import.meta.url)));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, 'src');
  await mkdir(source);
  for (const file of ['telemetry.js', 'bus.js']) {
    await copyFile(new URL(`../src/${file}`, import.meta.url), join(source, file));
  }
  const expectedVersion = '7.8.9';
  await writeFile(join(root, 'package.json'), JSON.stringify({ type: 'module', version: expectedVersion }));

  const exported = {};
  const capture = (signal, getResource) => (items, done) => {
    exported[signal] = getResource(items).attributes['service.version'];
    done({ code: 0 }); // Successful export without an HTTP request.
  };
  t.mock.method(OTLPTraceExporter.prototype, 'export', capture('traces', (spans) => spans[0].resource));
  t.mock.method(OTLPMetricExporter.prototype, 'export', capture('metrics', (batch) => batch.resource));
  t.mock.method(OTLPLogExporter.prototype, 'export', capture('logs', (records) => records[0].resource));
  const meters = t.mock.method(MeterProvider.prototype, 'getMeter');
  const loggers = t.mock.method(LoggerProvider.prototype, 'getLogger');

  const previousEndpoint = process.env.SIGNOZ_OTLP_ENDPOINT;
  process.env.SIGNOZ_OTLP_ENDPOINT = 'http://127.0.0.1:1';
  t.after(() => {
    if (previousEndpoint === undefined) delete process.env.SIGNOZ_OTLP_ENDPOINT;
    else process.env.SIGNOZ_OTLP_ENDPOINT = previousEndpoint;
  });

  const { m, slog, swarm, tracer } = await import(pathToFileURL(join(source, 'telemetry.js')));
  const meterProvider = meters.mock.calls[0].this;
  const loggerProvider = loggers.mock.calls[0].this;
  tracer.startSpan('fixture').end();
  m.tokens.add(1);
  slog('info', 'fixture');
  await Promise.all([swarm.shutdown(), meterProvider.forceFlush(), loggerProvider.forceFlush()]);
  await Promise.all([meterProvider.shutdown(), loggerProvider.shutdown()]);

  assert.deepEqual(exported, { traces: expectedVersion, metrics: expectedVersion, logs: expectedVersion });
});
