let account = '';
export function setAccount(uid: string) { account = uid; }
export function accountKey(key: string) { return account ? key + '.' + account : key; }

type Validator = typeof import('../refs/store').parseStoredRef;
export let restore: ((validate: Validator) => Promise<void>) | undefined;
export function beforeHydration(fn: NonNullable<typeof restore>) { restore = fn; }
