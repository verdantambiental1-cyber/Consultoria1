import { pgTable, uuid, integer, text, jsonb, timestamp, uniqueIndex, index } from "drizzle-orm/pg-core";
import { controlNotifications } from "./control-automation";

export const controlNotificationAttempts = pgTable("vc_notification_attempts", {
  id: uuid("id").defaultRandom().primaryKey(),
  notificationId: uuid("notification_id").notNull().references(() => controlNotifications.id, { onDelete: "cascade" }),
  attemptNumber: integer("attempt_number").notNull(),
  recipient: text("recipient").notNull(),
  cc: jsonb("cc").notNull().default([]),
  status: text("status").notNull().default("sending"),
  providerId: text("provider_id"),
  error: text("error"),
  startedAt: timestamp("started_at", { withTimezone: true }).defaultNow().notNull(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
}, (table) => [
  uniqueIndex("vc_notification_attempt_number").on(table.notificationId, table.attemptNumber),
  index("vc_notification_attempt_history").on(table.notificationId, table.startedAt),
]);
