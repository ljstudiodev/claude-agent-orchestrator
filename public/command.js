export function splitCommand(command) {
  const [name, ...args] = command.trim().split(/\s+/);
  return { name, args: args.join(' ') };
}
