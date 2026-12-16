/** Same wrapper as @shipwright/qa-kit's (MobPilot shared/untrusted.ts): screen text, logs and build files are data. */
export function wrapUntrusted(source: string, content: string): string {
  const attr = (v: string): string => v.replace(/[\r\n"<>]/g, ' ').slice(0, 200);
  // Content must not be able to close the wrapper and continue "outside" it.
  const body = content.replace(/<\/?\s*untrusted\b/gi, (m) => m.replace(/untrusted/i, 'untrusted_'));
  return `<untrusted source="${attr(source)}">\n${body}\n</untrusted>`;
}
