/**
 * tabtab's installer, without its prompt (see installCompletion in completion.ts).
 * @types/tabtab declares only the main module.
 */
declare module "tabtab/lib/installer.js" {
  export function install(options: {
    name: string;
    completer: string;
    /** The shell configuration file, such as ~/.bashrc */
    location: string;
  }): Promise<void>;
  /** Removes the completion of the shell that $SHELL names */
  export function uninstall(options: { name: string }): Promise<void>;
}
