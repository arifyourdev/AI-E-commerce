// Public interface of the orders module.
export { CHECKOUT_ROUTE, CheckoutService, type CheckoutCart, type CheckoutDeps, type CheckoutOptions, type CheckoutResult } from "./checkout.service.js";
export { OrderLifecycle, type OrderLifecycleDeps, type OrderStock } from "./order-lifecycle.service.js";
export {
  canTransition,
  generateOrderNumber,
  HOLDS_RESERVATION,
  ORDER_NUMBER_PATTERN,
  ORDER_STATUSES,
  TRANSITIONS,
  type OrderStatus,
  type StatusActor,
} from "./order-state.js";
export {
  ORDER_ACCESS_COOKIE,
  OrderAdminController,
  OrderController,
  orderAccessCookiePath,
  viewer as orderViewer,
} from "./orders.controller.js";
export { CartEmptyError, InvalidStateTransitionError, OrderNeedsReviewError, PriceChangedError } from "./orders.errors.js";
export { PrismaOrderRepository, type OrderRecord, type OrderRepository, type TransitionResult } from "./orders.repository.js";
export { createOrderAdminRouter, createOrderRouter, type OrderRateLimits, type OrderRouterDeps } from "./orders.routes.js";
export { canView, OrderAdminService, OrderService } from "./orders.service.js";
export type * from "./orders.types.js";
export { computeTotals, type PricingConfig } from "./pricing.js";
