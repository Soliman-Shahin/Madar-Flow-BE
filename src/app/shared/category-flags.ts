/**
 * Starter and default categories do not count against the plan limit, so only the server may set
 * those flags: the body validators pass the original request on, unknown fields included.
 */
export function withoutServerFlags<T extends Record<string, any>>(data: T): T {
  const { isStarter, isDefault, ...rest } = data ?? ({} as T);
  return rest as T;
}
