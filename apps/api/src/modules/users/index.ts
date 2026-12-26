// Public interface of the users module.
export { EmailTakenError, PrismaUserRepository, type UserRepository, type UserSearch } from "./users.repository.js";
export { normalizeEmail, toPublicUser, type PublicUser, type Role, type UserRecord, type UserSummary } from "./users.types.js";
