import { Schema } from "effect"

export class NeovimRpcError extends Schema.TaggedError<NeovimRpcError>()("NeovimRpcError", {
  method: Schema.String,
  cause: Schema.Defect(),
}) {}

export class DurableHarnessError extends Schema.TaggedError<DurableHarnessError>()("DurableHarnessError", {
  operation: Schema.String,
  cause: Schema.Defect(),
}) {}

export class RpcDecodeError extends Schema.TaggedError<RpcDecodeError>()("RpcDecodeError", {
  method: Schema.String,
  message: Schema.String,
}) {}

export class UnknownRpcMethodError extends Schema.TaggedError<UnknownRpcMethodError>()("UnknownRpcMethodError", {
  method: Schema.String,
}) {}

export class TryWorktreeError extends Schema.TaggedError<TryWorktreeError>()("TryWorktreeError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}
