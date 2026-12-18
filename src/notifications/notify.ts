import * as vscode from "vscode";

/** Fire-and-forget workbench toasts. Confirm/modals stay on `show*Message` with actions. */
export const notify = {
  info(message: string): void {
    void vscode.window.showInformationMessage(message);
  },
  warn(message: string): void {
    void vscode.window.showWarningMessage(message);
  },
  error(message: string): void {
    void vscode.window.showErrorMessage(message);
  },
};
