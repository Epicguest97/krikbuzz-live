import { fileURLToPath } from 'node:url';
import { CfnOutput, Duration, Fn, RemovalPolicy, Stack, Tags, type StackProps } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import { Platform } from 'aws-cdk-lib/aws-ecr-assets';
import * as elasticache from 'aws-cdk-lib/aws-elasticache';
import * as elb from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as rds from 'aws-cdk-lib/aws-rds';
import * as secrets from 'aws-cdk-lib/aws-secretsmanager';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import type { Construct } from 'constructs';

export interface KrikbuzzStackProps extends StackProps {
  /** App instances. With more than one, Valkey carries events between them. */
  instances: number;
  /** Extra free AI providers that deploy.sh found a key for. OpenRouter is always there. */
  extraLlmKeys?: string[];
}

/** GROQ_API_KEY is kept in /krikbuzz/groq-api-key, and so on. deploy.sh writes them. */
const keyParameter = (name: string) => `/krikbuzz/${name.toLowerCase().replaceAll('_', '-')}`;
/** The web app is on Vercel; anyone opening this backend in a browser is sent there. */
const WEB_URL = 'https://krikbuzz-live-xi-azure.vercel.app';
const ADMIN_EMAIL = 'admin@krikbuzz.example.com';
const PORT = 3000;

/** Fans -> Caddy (HTTPS, WSS) -> private load balancer -> Fargate -> Postgres and Valkey. */
export class KrikbuzzStack extends Stack {
  constructor(scope: Construct, id: string, props: KrikbuzzStackProps) {
    super(scope, id, props);
    const { instances, extraLlmKeys = [] } = props;
    if (!Number.isInteger(instances) || instances < 1) throw new Error('instances must be a whole number, 1 or more');
    Tags.of(this).add('project', 'krikbuzz-live');

    // No NAT gateway (about $40 a month): tasks have public IPs for outbound calls, but
    // their security group only accepts the load balancer. Data stores are in isolated subnets.
    const vpc = new ec2.Vpc(this, 'Vpc', {
      maxAzs: 2,
      natGateways: 0,
      subnetConfiguration: [
        { name: 'public', subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
        { name: 'data', subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: 24 },
      ],
    });
    const group = (name: string, description: string, allowAllOutbound = false) =>
      new ec2.SecurityGroup(this, name, { vpc, description, allowAllOutbound });
    const edgeSg = group('EdgeSg', 'Caddy: open to the internet', true);
    const albSg = group('AlbSg', 'Load balancer: Caddy only');
    const appSg = group('AppSg', 'App tasks: load balancer only', true);
    const dbSg = group('DbSg', 'Postgres: app tasks only');

    // Port 80 only redirects to HTTPS and answers certificate checks.
    for (const port of [80, 443]) edgeSg.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(port), 'Fans');
    albSg.addIngressRule(edgeSg, ec2.Port.tcp(80), 'Caddy');
    albSg.addEgressRule(appSg, ec2.Port.tcp(PORT), 'App tasks');
    appSg.addIngressRule(albSg, ec2.Port.tcp(PORT), 'Load balancer');
    dbSg.addIngressRule(appSg, ec2.Port.tcp(5432), 'App tasks');

    const db = new rds.DatabaseInstance(this, 'Db', {
      engine: rds.DatabaseInstanceEngine.postgres({ version: rds.PostgresEngineVersion.VER_17 }),
      instanceType: ec2.InstanceType.of(ec2.InstanceClass.T4G, ec2.InstanceSize.MICRO),
      vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
      securityGroups: [dbSg],
      credentials: rds.Credentials.fromGeneratedSecret('krikbuzz'),
      databaseName: 'krikbuzz',
      allocatedStorage: 20,
      storageType: rds.StorageType.GP3,
      storageEncrypted: true,
      // Free-plan accounts are limited to one day of backups.
      backupRetention: Duration.days(1),
      removalPolicy: RemovalPolicy.SNAPSHOT,
    });

    const environment: Record<string, string> = {
      PORT: String(PORT),
      PGSSLMODE: 'verify-full',
      NODE_EXTRA_CA_CERTS: '/app/rds.pem',
      TRUST_PROXY: '2', // Caddy, then the load balancer
      ADMIN_EMAIL,
      WEB_URL,
      // OpenRouter gives 50 free calls a day, so most are kept for Ask and chat moderation.
      // With Gemini, commentary has a quota of its own.
      LLM_BACKGROUND_CALLS_PER_DAY: extraLlmKeys.includes('GEMINI_API_KEY') ? '1000' : extraLlmKeys.length ? '80' : '15',
      COMMENTARY_CALLS_PER_MIN: extraLlmKeys.length ? '4' : '2',
    };
    if (instances > 1) environment.REDIS_URL = this.valkey(vpc, appSg, group('CacheSg', 'Valkey: app tasks only'));

    const password = (name: string, length: number) =>
      new secrets.Secret(this, name, { generateSecretString: { passwordLength: length, excludePunctuation: true } });
    const adminPassword = password('AdminPassword', 24);
    const dbField = (field: string) => ecs.Secret.fromSecretsManager(db.secret!, field);

    const cluster = new ecs.Cluster(this, 'Cluster', { vpc });
    const task = new ecs.FargateTaskDefinition(this, 'Task', {
      cpu: 512,
      memoryLimitMiB: 1024,
      runtimePlatform: { cpuArchitecture: ecs.CpuArchitecture.ARM64, operatingSystemFamily: ecs.OperatingSystemFamily.LINUX },
    });
    task.addContainer('app', {
      image: ecs.ContainerImage.fromAsset(fileURLToPath(new URL('..', import.meta.url)), { platform: Platform.LINUX_ARM64 }),
      portMappings: [{ containerPort: PORT }],
      environment,
      secrets: {
        PGHOST: dbField('host'),
        PGPORT: dbField('port'),
        PGUSER: dbField('username'),
        PGPASSWORD: dbField('password'),
        PGDATABASE: dbField('dbname'),
        JWT_SECRET: ecs.Secret.fromSecretsManager(password('JwtSecret', 64)),
        ADMIN_PASSWORD: ecs.Secret.fromSecretsManager(adminPassword),
        // Written by deploy.sh, so the key is never in the template or in git.
        OPENROUTER_API_KEY: this.llmKey('OpenRouterKey', 'OPENROUTER_API_KEY'),
        ...Object.fromEntries(extraLlmKeys.map((name) => [name, this.llmKey(name, name)])),
      },
      logging: ecs.LogDrivers.awsLogs({
        streamPrefix: 'app',
        logGroup: new logs.LogGroup(this, 'Logs', { retention: logs.RetentionDays.ONE_WEEK, removalPolicy: RemovalPolicy.DESTROY }),
      }),
    });
    const service = new ecs.FargateService(this, 'Service', {
      cluster,
      taskDefinition: task,
      desiredCount: instances,
      assignPublicIp: true,
      vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
      securityGroups: [appSg],
      // With one instance and no Valkey, two running together would split the fans.
      minHealthyPercent: instances > 1 ? 50 : 0,
      maxHealthyPercent: instances > 1 ? 200 : 100,
      circuitBreaker: { rollback: true },
      healthCheckGracePeriod: Duration.seconds(60),
    });

    const alb = new elb.ApplicationLoadBalancer(this, 'Alb', {
      vpc,
      internetFacing: false,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
      securityGroup: albSg,
      idleTimeout: Duration.minutes(5),
      dropInvalidHeaderFields: true,
    });
    alb.addListener('Http', { port: 80, open: false }).addTargets('App', {
      port: PORT,
      protocol: elb.ApplicationProtocol.HTTP,
      targets: [service],
      deregistrationDelay: Duration.seconds(10),
      healthCheck: { path: '/api/health', interval: Duration.seconds(10), timeout: Duration.seconds(5), healthyThresholdCount: 2 },
    });

    const host = this.edge(vpc, edgeSg, alb);
    new CfnOutput(this, 'Url', { value: `https://${host}` });
    new CfnOutput(this, 'AdminEmail', { value: ADMIN_EMAIL });
    new CfnOutput(this, 'AdminPasswordSecret', { value: adminPassword.secretName });
  }

  /**
   * HTTPS without owning a domain: sslip.io resolves 1-2-3-4.sslip.io to 1.2.3.4, and
   * Caddy gets and renews a certificate for that name. Push, voice and the PWA need HTTPS.
   */
  private edge(vpc: ec2.Vpc, securityGroup: ec2.SecurityGroup, alb: elb.ApplicationLoadBalancer): string {
    const ip = new ec2.CfnEIP(this, 'EdgeIp', { domain: 'vpc' });
    const host = `${Fn.join('-', Fn.split('.', ip.attrPublicIp, 4))}.sslip.io`;
    const userData = ec2.UserData.forLinux();
    userData.addCommands(
      'set -eux',
      'dnf install -y docker',
      'systemctl enable --now docker',
      `docker run -d --name caddy --restart always --network host -v caddy:/data public.ecr.aws/docker/library/caddy:2-alpine caddy reverse-proxy --from ${host} --to ${alb.loadBalancerDnsName}:80`,
    );
    const server = new ec2.Instance(this, 'Edge', {
      vpc,
      // The second zone: ap-south-1a has run out of t4g.micro before.
      vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC, availabilityZones: [vpc.availabilityZones[1]!] },
      associatePublicIpAddress: true, // needed to boot before the fixed address is attached
      securityGroup,
      instanceType: ec2.InstanceType.of(ec2.InstanceClass.T4G, ec2.InstanceSize.MICRO),
      machineImage: ec2.MachineImage.latestAmazonLinux2023({ cpuType: ec2.AmazonLinuxCpuType.ARM_64, cachedInContext: true }),
      requireImdsv2: true,
      userData,
      userDataCausesReplacement: true,
    });
    // Shell access goes through Session Manager, so there is no SSH port.
    server.role.addManagedPolicy(iam.ManagedPolicy.fromAwsManagedPolicyName('AmazonSSMManagedInstanceCore'));
    new ec2.CfnEIPAssociation(this, 'EdgeIpAttachment', { allocationId: ip.attrAllocationId, instanceId: server.instanceId });
    return host;
  }

  private llmKey(id: string, name: string) {
    return ecs.Secret.fromSsmParameter(ssm.StringParameter.fromSecureStringParameterAttributes(this, id, { parameterName: keyParameter(name) }));
  }

  private valkey(vpc: ec2.Vpc, appSg: ec2.SecurityGroup, cacheSg: ec2.SecurityGroup): string {
    cacheSg.addIngressRule(appSg, ec2.Port.tcp(6379), 'App tasks');
    const subnets = new elasticache.CfnSubnetGroup(this, 'CacheSubnets', {
      description: 'Krikbuzz Live data subnets',
      subnetIds: vpc.selectSubnets({ subnetType: ec2.SubnetType.PRIVATE_ISOLATED }).subnetIds,
    });
    const cache = new elasticache.CfnReplicationGroup(this, 'Cache', {
      replicationGroupDescription: 'Krikbuzz Live events and rate limits',
      engine: 'valkey',
      engineVersion: '8.0',
      cacheNodeType: 'cache.t4g.micro',
      numCacheClusters: 1,
      automaticFailoverEnabled: false,
      transitEncryptionEnabled: true,
      atRestEncryptionEnabled: true,
      cacheSubnetGroupName: subnets.ref,
      securityGroupIds: [cacheSg.securityGroupId],
    });
    return `rediss://${cache.attrPrimaryEndPointAddress}:${cache.attrPrimaryEndPointPort}`;
  }
}
