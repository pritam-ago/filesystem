import type { NextFunction, Request, Response } from 'express';

/**
 * Every object a user owns lives under users/<id>/. The API accepts full object
 * keys from the browser, so each one has to be checked against that prefix:
 * a valid token says who is asking, not what they may touch.
 */
export const userPrefix = (userId: string): string => `users/${userId}/`;

// S3 treats '..' as an ordinary name, but some S3-compatible stores resolve it
// like a path, which would step outside the prefix the check just approved.
export const hasDotSegment = (value: string): boolean =>
  value.split('/').some((part) => part === '..' || part === '.');

export const ownsKey = (userId: string, key: string): boolean => {
  const prefix = userPrefix(userId);
  return key.startsWith(prefix) && key.length > prefix.length && !hasDotSegment(key);
};

/** For routes that take a `key` in the body or the query string. */
export const requireOwnKey = (req: Request, res: Response, next: NextFunction): void => {
  const key: unknown = req.body?.key ?? req.query.key;

  if (typeof key !== 'string' || !key) {
    res.status(400).json({ message: 'Key is required' });
    return;
  }
  if (!ownsKey(req.user!.userId, key)) {
    res.status(403).json({ message: 'You do not have access to this file' });
    return;
  }
  next();
};

/** For routes that build a key from names the browser sends. */
export const rejectDotSegments = (req: Request, res: Response, next: NextFunction): void => {
  const values: unknown[] = [
    req.body?.folder,
    req.body?.fileName,
    req.body?.folderPath,
    req.body?.currentFolder,
    req.query.prefix,
    req.params[0],
  ];

  for (const value of values) {
    if (value === undefined || value === null) continue;
    if (typeof value !== 'string' || hasDotSegment(value)) {
      res.status(400).json({ message: 'Invalid file or folder name' });
      return;
    }
  }
  next();
};
