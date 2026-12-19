// Static checks of the deploy/local-stack files (GOAL-048, GOAL-049). Docker is not run.
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
// The repo-root files only exist in a full checkout; a backend-only tree skips this suite.
const REQUIRED = ['docker-compose.yml', 'website/backend/docker-compose.yml', 'render.yaml', '.env.example',
  'website/web-app/nginx.conf', 'website/web-app/Dockerfile', 'website/backend/Dockerfile', 'website/backend/package.json'];
const HAVE_ALL = REQUIRED.every((p) => fs.existsSync(path.join(ROOT, p)));
// In CI (full checkout) a missing file is a failure, never a silent skip.
if (!HAVE_ALL && process.env.CI) {
  throw new Error('deploy_config: repo-root deploy files missing in CI: ' + REQUIRED.filter((p) => !fs.existsSync(path.join(ROOT, p))).join(', '));
}
const describeIf = HAVE_ALL ? describe : describe.skip;
const strip = (t) => t.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');

const files = !HAVE_ALL ? {} : {
  compose: strip(read('docker-compose.yml')),
  backendCompose: strip(read('website/backend/docker-compose.yml')),
  render: strip(read('render.yaml')),
  env: read('.env.example'),
  nginx: read('website/web-app/nginx.conf'),
  webDockerfile: read('website/web-app/Dockerfile'),
  beDockerfile: read('website/backend/Dockerfile'),
  pkg: read('website/backend/package.json'),
};
const deployFiles = ['compose', 'backendCompose', 'render', 'webDockerfile', 'beDockerfile', 'pkg'];

describeIf('data-loss flags', () => {
  test.each(deployFiles)('%s has no --accept-data-loss / --force-reset / migrate reset', (k) => {
    expect(files[k]).not.toMatch(/--accept-data-loss/);
    expect(files[k]).not.toMatch(/--force-reset/);
    expect(files[k]).not.toMatch(/migrate\s+reset/);
  });
  test('render.yaml keeps prisma db push', () => {
    expect(files.render).toMatch(/npx prisma db push\s*&&/);
  });
  test('compose runs prisma db push before starting', () => {
    expect(files.compose).toMatch(/prisma db push\s*&&\s*npm start/);
  });
});

describeIf('root docker-compose.yml', () => {
  test('services', () => {
    for (const s of ['postgres', 'backend', 'frontend']) {
      expect(files.compose).toMatch(new RegExp(`^  ${s}:`, 'm'));
    }
  });
  test('required variables have no default', () => {
    expect(files.compose).toMatch(/\$\{POSTGRES_PASSWORD:\?[^}]+\}/);
    expect(files.compose).toMatch(/\$\{JWT_SECRET:\?[^}]+\}/);
    expect(files.compose).not.toMatch(/\$\{POSTGRES_PASSWORD:-/);
    expect(files.compose).not.toMatch(/\$\{JWT_SECRET:-/);
  });
  test('MQTT and origin variables passed to backend', () => {
    for (const v of ['MQTT_URI', 'MQTT_USER', 'MQTT_PASS', 'ALLOWED_ORIGIN', 'JWT_ISSUER', 'JWT_AUDIENCE',
      'EVENT_RETENTION_DAYS', 'ALERT_OFFLINE_MINUTES']) {
      expect(files.compose).toMatch(new RegExp(`^\\s+${v}: \\$\\{${v}`, 'm'));
    }
    expect(files.compose).toMatch(/ALLOWED_ORIGIN: \$\{ALLOWED_ORIGIN:-http:\/\/localhost:8080\}/);
  });
  test('no 1883 anywhere', () => {
    expect(files.compose).not.toMatch(/1883/);
    expect(files.backendCompose).not.toMatch(/1883/);
    expect(files.beDockerfile).not.toMatch(/1883/);
  });
  test('postgres is not published, or only on 127.0.0.1', () => {
    const lines = files.compose.split('\n').filter((l) => /5432:5432/.test(l) && /^\s*-/.test(l));
    for (const l of lines) expect(l).toMatch(/127\.0\.0\.1:5432:5432/);
  });
  test('web built with VITE_API_URL build arg', () => {
    expect(files.compose).toMatch(/args:\s*\n\s+VITE_API_URL:/);
    expect(files.webDockerfile).toMatch(/^ARG VITE_API_URL/m);
  });
  test('web published on 8080', () => {
    expect(files.compose).toMatch(/"8080:80"/);
  });
});

describeIf('nginx.conf', () => {
  test('proxies /api and /auth and /health with X-Forwarded-For', () => {
    expect(files.nginx).toMatch(/location \/api\/ \{[^}]*proxy_pass http:\/\/backend:3000[^}]*X-Forwarded-For/);
    expect(files.nginx).toMatch(/location \/auth \{[^}]*proxy_pass http:\/\/backend:3000[^}]*X-Forwarded-For/);
    expect(files.nginx).toMatch(/proxy_pass http:\/\/backend:3000/);
    expect(files.nginx).toMatch(/proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;/);
    expect(files.nginx).toMatch(/location \/health/);
  });
});

describeIf('render.yaml', () => {
  test('declares the new env keys', () => {
    for (const k of ['ALLOWED_ORIGIN', 'JWT_ISSUER', 'JWT_AUDIENCE', 'EVENT_RETENTION_DAYS', 'ALERT_OFFLINE_MINUTES']) {
      expect(files.render).toMatch(new RegExp(`- key: ${k}\\b`));
    }
    expect(files.render).toMatch(/key: ALLOWED_ORIGIN\s*\n\s+value: https:\/\/mrhan68\.github\.io\s*$/m);
  });
  test('secrets are not literal values', () => {
    expect(files.render).toMatch(/key: JWT_SECRET\s*\n\s+generateValue: true/);
    for (const k of ['DATABASE_URL', 'MQTT_USER', 'MQTT_PASS']) {
      expect(files.render).toMatch(new RegExp(`key: ${k}\\s*\\n\\s+sync: false`));
    }
  });
});

describeIf('.env.example', () => {
  const vars = {};
  (files.env || '').split('\n').forEach((l) => {
    const m = l.match(/^([A-Z][A-Z0-9_]*)=(.*)$/);
    if (m) vars[m[1]] = m[2].replace(/^["']|["']$/g, '');
  });
  test('documents every variable', () => {
    for (const k of ['POSTGRES_PASSWORD', 'JWT_SECRET', 'MQTT_URI', 'MQTT_USER', 'MQTT_PASS', 'ALLOWED_ORIGIN',
      'VITE_API_URL', 'JWT_ISSUER', 'JWT_AUDIENCE', 'EVENT_RETENTION_DAYS', 'ALERT_OFFLINE_MINUTES']) {
      expect(Object.keys(vars)).toContain(k);
    }
  });
  test('secrets are empty placeholders', () => {
    for (const k of ['POSTGRES_PASSWORD', 'JWT_SECRET', 'MQTT_USER', 'MQTT_PASS', 'MQTT_URI']) {
      expect(vars[k]).toBe('');
    }
  });
  test('no real-looking secrets', () => {
    expect(files.env).not.toMatch(/-----BEGIN/);
    expect(files.env).not.toMatch(/AKIA[0-9A-Z]{16}/);
    expect(files.env).not.toMatch(/[A-Za-z0-9+/_-]{32,}/);
    expect(files.env).not.toMatch(/\/\/[^\s/:@]+:[^\s/@]+@/); // credentials in a URL
  });
  test('no 1883', () => {
    expect(files.env).not.toMatch(/1883/);
  });
});
