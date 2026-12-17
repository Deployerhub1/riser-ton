import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/utils";

export function Pill({ className, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button className={cn("pill", className)} {...props} />;
}

export function Ghost({ className, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button className={cn("ghost", className)} {...props} />;
}

export function Field(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={cn("field", props.className)} />;
}

export function Panel({ children, className }: { children: ReactNode; className?: string }) {
  return <section className={cn("panel", className)}>{children}</section>;
}

export function Figure({
  label,
  value,
  hint,
  tone = "idle",
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: "idle" | "gain" | "loss";
}) {
  return (
    <div className="figure">
      <div className="figure-label">{label}</div>
      <div
        className={cn(
          "figure-value",
          tone === "gain" && "text-lime is-gain",
          tone === "loss" && "text-loss is-loss",
        )}
      >
        {value}
      </div>
      {hint ? <div className="figure-hint">{hint}</div> : null}
    </div>
  );
}
