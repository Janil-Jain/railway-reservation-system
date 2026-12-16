import { z } from 'zod';

/** Lowercased, trimmed email. The API and the web form use the same rule. */
export const Email = z.string().trim().toLowerCase().pipe(z.email().max(254));

/** Length bounds: 10 for strength; 128 caps the cost of hashing attacker-supplied input. */
export const Password = z.string().min(10).max(128);

export const RegisterRequest = z.object({
  email: Email,
  password: Password,
  fullName: z.string().trim().min(1).max(100),
});
export type RegisterRequest = z.infer<typeof RegisterRequest>;

export const LoginRequest = z.object({
  email: Email,
  // No length rules on login: never hint at the password policy to someone guessing.
  password: z.string().min(1).max(128),
});
export type LoginRequest = z.infer<typeof LoginRequest>;

export const UserRole = z.enum(['PASSENGER', 'ADMIN']);
export type UserRole = z.infer<typeof UserRole>;

export const User = z.object({
  id: z.uuid(),
  email: z.string(),
  fullName: z.string(),
  role: UserRole,
});
export type User = z.infer<typeof User>;

export const UserResponse = z.object({ user: User });
export type UserResponse = z.infer<typeof UserResponse>;
