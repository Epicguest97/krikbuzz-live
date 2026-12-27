import assert from 'node:assert/strict';
import { test } from 'node:test';
import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { KrikbuzzStack } from './stack.ts';

const synth = (instances: number) =>
  Template.fromStack(new KrikbuzzStack(new App(), 'Test', { env: { account: '111111111111', region: 'ap-south-1' }, instances }));
const two = synth(2);

test('only the HTTPS proxy is open to the internet', () => {
  const open = Object.entries(two.findResources('AWS::EC2::SecurityGroup')).flatMap(([id, g]) =>
    (g.Properties.SecurityGroupIngress ?? []).map((r: { FromPort: number }) => `${id.replace(/[0-9A-F]{8}$/, '')}:${r.FromPort}`),
  );
  assert.deepEqual(open.sort(), ['EdgeSg:443', 'EdgeSg:80']);
  const linked = Object.values(two.findResources('AWS::EC2::SecurityGroupIngress')).map((r) => r.Properties);
  assert.equal(linked.length, 4);
  assert.ok(linked.every((r) => r.SourceSecurityGroupId && !r.CidrIp && !r.CidrIpv6));
  two.hasResourceProperties('AWS::ElasticLoadBalancingV2::LoadBalancer', { Scheme: 'internal' });
  two.hasResourceProperties('AWS::RDS::DBInstance', { PubliclyAccessible: false, StorageEncrypted: true });
});

test('secrets reach the container by reference only', () => {
  const [task] = Object.values(two.findResources('AWS::ECS::TaskDefinition'));
  const app = task!.Properties.ContainerDefinitions[0];
  const names = app.Secrets.map((s: { Name: string }) => s.Name);
  for (const n of ['PGPASSWORD', 'JWT_SECRET', 'ADMIN_PASSWORD', 'OPENROUTER_API_KEY']) assert.ok(names.includes(n), n);
  assert.ok(!JSON.stringify(two.toJSON()).includes('sk-or-'));
});

test('extra AI keys are added only when there is one', () => {
  const secrets = (t: Template) => Object.values(t.findResources('AWS::ECS::TaskDefinition'))[0]!.Properties.ContainerDefinitions[0].Secrets.map((s: { Name: string }) => s.Name);
  assert.ok(!secrets(two).includes('GROQ_API_KEY'));
  const env = { account: '111111111111', region: 'ap-south-1' };
  assert.ok(secrets(Template.fromStack(new KrikbuzzStack(new App(), 'Test', { env, instances: 2, extraLlmKeys: ['GROQ_API_KEY'] }))).includes('GROQ_API_KEY'));
});

test('two instances share Valkey over TLS, one instance does without', () => {
  two.hasResourceProperties('AWS::ElastiCache::ReplicationGroup', { TransitEncryptionEnabled: true });
  two.hasResourceProperties('AWS::ECS::Service', { DesiredCount: 2 });
  const one = synth(1);
  one.resourceCountIs('AWS::ElastiCache::ReplicationGroup', 0);
  one.hasResourceProperties('AWS::ECS::Service', { DesiredCount: 1, DeploymentConfiguration: Match.objectLike({ MaximumPercent: 100 }) });
});
