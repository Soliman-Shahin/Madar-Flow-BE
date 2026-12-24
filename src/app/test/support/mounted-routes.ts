import { Router } from 'express';

/**
 * Lists every route really mounted on the app. Import this BEFORE `../app`: Express 5 does not
 * keep the mount path of a sub-router, so `use` is wrapped to remember it.
 */
const mountPaths = new WeakMap<object, string>();
const proto = (Router as any).prototype;
const originalUse = proto.use;
proto.use = function (this: any, ...args: any[]) {
  const before = this.stack.length;
  const result = originalUse.apply(this, args);
  const path = typeof args[0] === 'string' ? args[0] : '';
  for (const layer of this.stack.slice(before)) mountPaths.set(layer, path);
  return result;
};

export interface MountedRoute {
  method: string;
  path: string;
}

export function mountedRoutes(app: any): MountedRoute[] {
  const found: MountedRoute[] = [];
  const walk = (stack: any[], prefix: string) => {
    for (const layer of stack) {
      if (layer.route) {
        const paths = [layer.route.path].flat();
        for (const path of paths) {
          if (typeof path !== 'string') continue; // the CORS preflight regexp
          for (const method of Object.keys(layer.route.methods)) {
            found.push({
              method: method.toUpperCase(),
              path: (prefix + path)
                .replace(/\/+/g, '/')
                .replace(/(.)\/$/, '$1'),
            });
          }
        }
      } else if (Array.isArray(layer.handle?.stack)) {
        walk(layer.handle.stack, prefix + (mountPaths.get(layer) ?? ''));
      }
    }
  };
  walk(app.router.stack, '');
  return found;
}
