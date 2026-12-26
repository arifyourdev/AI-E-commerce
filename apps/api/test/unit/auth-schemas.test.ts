import { describe, expect, it } from "vitest";
import { loginSchema, PASSWORD_MAX_BYTES, registerSchema } from "../../src/modules/auth/auth.schemas.js";

const register = (body: Record<string, unknown>) => registerSchema.body.safeParse(body);
const valid = { email: "alice@example.com", password: "correct horse 1", name: "Alice" };

describe("registerSchema", () => {
  it("trims and lower-cases the email and trims the name", () => {
    const result = register({ ...valid, email: "  Alice@Example.COM ", name: "  Alice  " });
    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({ email: "alice@example.com", name: "Alice" });
  });

  it.each([
    ["not-an-email", "email"],
    ["a@b", "email"],
  ])("rejects the email %s", (email, path) => {
    const result = register({ ...valid, email });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual([path]);
  });

  it.each([
    ["short1", /at least 8/],
    ["onlyletters", /letter and one digit/],
    ["12345678", /letter and one digit/],
  ])("rejects the weak password %s", (password, message) => {
    const result = register({ ...valid, password });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((i) => i.message).join(" ")).toMatch(message);
  });

  it("accepts non-Latin letters and digits", () => {
    expect(register({ ...valid, password: "пароль١٢٣ab" }).success).toBe(true);
  });

  it("counts the password limit in UTF-8 bytes, not characters", () => {
    const ascii = "a1" + "x".repeat(PASSWORD_MAX_BYTES - 2); // exactly 72 bytes
    expect(register({ ...valid, password: ascii }).success).toBe(true);
    expect(register({ ...valid, password: ascii + "x" }).success).toBe(false);
    // "é" is 2 bytes: 37 characters but 73 bytes, so it is over the limit.
    const multibyte = "1" + "é".repeat(36);
    expect(multibyte.length).toBe(37);
    expect(register({ ...valid, password: multibyte }).success).toBe(false);
  });

  it("rejects unknown fields such as role (no privilege escalation by mass assignment)", () => {
    const result = register({ ...valid, role: "ADMIN" });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.code).toBe("unrecognized_keys");
  });

  it("requires a non-blank name", () => {
    expect(register({ ...valid, name: "   " }).success).toBe(false);
  });
});

describe("loginSchema", () => {
  it("does not apply strength rules (old passwords stay valid)", () => {
    expect(loginSchema.body.safeParse({ email: "A@B.co", password: "x" }).data).toEqual({ email: "a@b.co", password: "x" });
  });

  it("caps the size and rejects an empty password", () => {
    expect(loginSchema.body.safeParse({ email: "a@b.co", password: "" }).success).toBe(false);
    expect(loginSchema.body.safeParse({ email: "a@b.co", password: "x".repeat(1025) }).success).toBe(false);
  });
});
