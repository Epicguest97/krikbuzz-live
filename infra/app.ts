import { App } from 'aws-cdk-lib';
import { KrikbuzzStack } from './stack.ts';

const app = new App();
new KrikbuzzStack(app, 'KrikbuzzLive', {
  // Mumbai: closest to the fans. Override with `-c region=...`.
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: app.node.tryGetContext('region') ?? 'ap-south-1' },
  instances: Number(app.node.tryGetContext('instances') ?? 2),
  extraLlmKeys: (app.node.tryGetContext('llmKeys') ?? '').split(',').filter(Boolean),
  description: 'Krikbuzz Live: Caddy, ALB, Fargate, RDS Postgres and Valkey',
});
