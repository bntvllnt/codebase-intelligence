import { fileOperations } from "./file-ops.js";
import { projectOperations } from "./project-ops.js";
import { qualityOperations } from "./quality-ops.js";
import { structureOperations } from "./structure-ops.js";
import { symbolOperations } from "./symbol-ops.js";
import { operationNames, type OperationName } from "./types.js";

export const operations = {
  ...fileOperations,
  ...symbolOperations,
  ...structureOperations,
  ...qualityOperations,
  ...projectOperations,
} as const;

export type RegisteredOperation = typeof operations[OperationName];

export const operationList: readonly RegisteredOperation[] = operationNames.map((name) => operations[name]);

export function getOperation(name: OperationName): RegisteredOperation {
  return operations[name];
}

export function getOperationByCliCommand(command: string): RegisteredOperation | undefined {
  return operationList.find((operation) => operation.cliCommand === command);
}

export function getOperationByMcpTool(toolName: string): RegisteredOperation | undefined {
  return operationList.find((operation) => operation.mcpTool === toolName);
}
