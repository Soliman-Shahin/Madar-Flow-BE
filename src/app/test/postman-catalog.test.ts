// First: it records the paths while the routers are being mounted.
import { mountedRoutes } from './support/mounted-routes';
import { execFileSync } from 'child_process';
import { readFileSync } from 'fs';
import path from 'path';
import { configureExpressApp } from '../app';

const root = path.resolve(__dirname, '../../..');

it('the Postman catalog covers every mounted route', () => {
  execFileSync(process.execPath, ['scripts/build-postman-catalog.cjs'], {
    cwd: root,
  });
  const { paths } = JSON.parse(
    readFileSync(path.join(root, 'postman/openapi.json'), 'utf8')
  );
  const catalog = Object.entries<object>(paths).flatMap(([route, item]) =>
    Object.keys(item).map((method) => `${method.toUpperCase()} ${route}`)
  );
  const mounted = mountedRoutes(configureExpressApp()).map(
    ({ method, path: route }) =>
      `${method} ${route.replace('/v1/', '/').replace(/:(\w+)/g, '{$1}')}`
  );
  expect(catalog.sort()).toEqual([...new Set(mounted)].sort());
}, 60000);
