export function fill(template, values) {
  return template.replace(/\{(\w+)\}/g, (_, key) => values[key] ?? '');
}

export function describe(item, { messages, sources = {} }) {
  const fallback = item.message ?? item.detail ?? '';
  const template = messages[item.code];
  if (!template) return fallback;

  const { source, version, method, ...rest } = item.params ?? {};
  return fill(template, {
    ...rest,
    using: source && sources[source] ? fill(messages.using, { source: sources[source] }) : '',
    version: version ? ` (${version})` : '',
    method: method ? ` (${method})` : '',
  });
}
