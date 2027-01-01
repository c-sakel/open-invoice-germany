import { dotClass } from "./project-ui";

/** Farbpunkt eines Projekts; die Farbe trägt nie allein die Bedeutung, daneben steht immer der Name. */
export function ProjectDot({ color, className = "h-2.5 w-2.5" }: { color: string; className?: string }) {
  return <span aria-hidden="true" className={`inline-block shrink-0 rounded-full ${className} ${dotClass(color)}`} />;
}
