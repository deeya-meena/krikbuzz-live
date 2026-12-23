import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { db } from "../db/index.js";
import { users } from "../db/schema.js";
import { requireAuth, signToken, type AuthUser } from "../middleware/auth.js";
import { asyncHandler } from "../middleware/asyncHandler.js";
import { createSlidingWindowLimiter } from "../middleware/rateLimit.js";

const router = Router();

const authRateLimiter = createSlidingWindowLimiter({
  maxRequests: 20,
  windowMs: 60_000,
  keyFn: (req) => req.ip ?? "anon",
  message: "Too many authentication attempts. Please try again in a minute.",
});

const signupSchema = z.object({
  email: z.string().trim().email("Valid email is required").max(160),
  password: z
    .string()
    .min(6, "Password must be at least 6 characters")
    .max(128),
  name: z.string().trim().min(1, "Name is required").max(80),
});

const loginSchema = z.object({
  email: z.string().trim().email("Valid email is required").max(160),
  password: z.string().min(1, "Password is required").max(128),
});

function toPublicUser(row: {
  id: string;
  email: string;
  name: string;
  role: string;
}): AuthUser {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role === "admin" ? "admin" : "fan",
  };
}

router.post("/signup", authRateLimiter, asyncHandler(async (req: Request, res: Response) => {
  const parsed = signupSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid signup payload",
      details: parsed.error.flatten().fieldErrors,
    });
    return;
  }

  const email = parsed.data.email.toLowerCase();
  const [existing] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, email))
    .limit(1);

  if (existing) {
    res.status(409).json({ error: "An account with this email already exists" });
    return;
  }

  const passwordHash = await bcrypt.hash(parsed.data.password, 10);
  // Always enforce 'fan' role server-side on public signup
  const [created] = await db
    .insert(users)
    .values({
      id: crypto.randomUUID(),
      email,
      name: parsed.data.name,
      passwordHash,
      role: "fan",
    })
    .returning({
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
    });

  const user = toPublicUser(created);
  const token = signToken(user);
  res.status(201).json({ token, user });
}));

router.post("/login", authRateLimiter, asyncHandler(async (req: Request, res: Response) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid login payload",
      details: parsed.error.flatten().fieldErrors,
    });
    return;
  }

  const email = parsed.data.email.toLowerCase();
  const [found] = await db
    .select()
    .from(users)
    .where(eq(users.email, email))
    .limit(1);

  if (!found) {
    res.status(401).json({ error: "Invalid email or password" });
    return;
  }

  const ok = await bcrypt.compare(parsed.data.password, found.passwordHash);
  if (!ok) {
    res.status(401).json({ error: "Invalid email or password" });
    return;
  }

  const user = toPublicUser(found);
  const token = signToken(user);
  res.status(200).json({ token, user });
}));

router.get("/me", requireAuth, asyncHandler(async (req: Request, res: Response) => {
  const [found] = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
    })
    .from(users)
    .where(eq(users.id, req.user!.id))
    .limit(1);

  if (!found) {
    res.status(404).json({ error: "User not found" });
    return;
  }

  res.status(200).json({ user: toPublicUser(found) });
}));

export default router;
