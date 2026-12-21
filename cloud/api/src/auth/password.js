import argon2 from 'argon2';
import { CloudError } from '../errors.js';

// Argon2id remains the library default; these costs are explicit so they can
// be reviewed and recorded rather than changing silently with a dependency.
const ARGON2_OPTIONS = {
  memoryCost: 65536,
  timeCost: 3,
  parallelism: 4,
};

export function validatePassword(password) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 128) {
    throw new CloudError(400, 'weak_password', 'Password must be 12-128 characters long');
  }
}

export async function hashPassword(password) {
  validatePassword(password);
  return argon2.hash(password, ARGON2_OPTIONS);
}

export async function verifyPassword(hash, password) {
  return argon2.verify(hash, password);
}
