"use client";

import { useState, type InputHTMLAttributes, type ReactNode } from "react";
import { darkControl, darkHint, darkLabel } from "@/lib/ui/dark-surfaces";
import {
  isCompleteBrDateMask,
  isCompleteBrTimeMask,
  maskBrDateInput,
  maskBrTimeInput,
} from "@/lib/br-datetime-mask";
import { parseCivilDate, parseMinuteOfDay } from "@/server/modules/sessions/extraordinary-input";

type CommonProps = {
  label: string;
  name: string;
  hint?: string;
  defaultValue?: string;
  required?: boolean;
  disabled?: boolean;
  className?: string;
};

function FieldShell({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label className={darkLabel}>
      {label}
      {children}
      {hint ? <span className={darkHint}>{hint}</span> : null}
    </label>
  );
}

type MaskedProps = CommonProps &
  Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "defaultValue" | "onChange" | "type" | "name">;

/** Data BR mascarada (dd/mm/aaaa). Valida calendário no blur / constraint. */
export function BrDateField({
  label,
  name,
  hint,
  defaultValue = "",
  required,
  disabled,
  className,
  ...rest
}: MaskedProps) {
  const maskedDefault = maskBrDateInput(defaultValue);
  const [value, setValue] = useState(maskedDefault);
  const [prevDefault, setPrevDefault] = useState(maskedDefault);
  if (maskedDefault !== prevDefault) {
    setPrevDefault(maskedDefault);
    setValue(maskedDefault);
  }

  const complete = isCompleteBrDateMask(value);
  const valid = !complete || parseCivilDate(value) !== null;

  return (
    <FieldShell label={label} hint={hint}>
      <input
        {...rest}
        name={name}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        spellCheck={false}
        maxLength={10}
        placeholder="dd/mm/aaaa"
        title="Use dd/mm/aaaa"
        pattern="\d{2}/\d{2}/\d{4}"
        required={required}
        disabled={disabled}
        value={value}
        aria-invalid={complete && !valid}
        onChange={(event) => setValue(maskBrDateInput(event.target.value))}
        onBlur={() => {
          if (!value) return;
          setValue(maskBrDateInput(value));
        }}
        className={`${darkControl}${className ? ` ${className}` : ""}${
          complete && !valid ? " border-red-400/50 focus:border-red-400/70 focus:ring-red-400/20" : ""
        }`}
      />
      {complete && !valid ? (
        <span className="text-xs font-normal text-red-200/90">Data inválida.</span>
      ) : null}
    </FieldShell>
  );
}

/** Hora 24h mascarada (HH:mm). */
export function BrTimeField({
  label,
  name,
  hint,
  defaultValue = "",
  required,
  disabled,
  className,
  ...rest
}: MaskedProps) {
  const maskedDefault = maskBrTimeInput(defaultValue);
  const [value, setValue] = useState(maskedDefault);
  const [prevDefault, setPrevDefault] = useState(maskedDefault);
  if (maskedDefault !== prevDefault) {
    setPrevDefault(maskedDefault);
    setValue(maskedDefault);
  }

  const complete = isCompleteBrTimeMask(value);
  const valid = !complete || parseMinuteOfDay(value) !== null;

  return (
    <FieldShell label={label} hint={hint}>
      <input
        {...rest}
        name={name}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        spellCheck={false}
        maxLength={5}
        placeholder="HH:mm"
        title="Horário 24h (HH:mm)"
        pattern="\d{2}:\d{2}"
        required={required}
        disabled={disabled}
        value={value}
        aria-invalid={complete && !valid}
        onChange={(event) => setValue(maskBrTimeInput(event.target.value))}
        onBlur={() => {
          if (!value) return;
          setValue(maskBrTimeInput(value));
        }}
        className={`${darkControl}${className ? ` ${className}` : ""}${
          complete && !valid ? " border-red-400/50 focus:border-red-400/70 focus:ring-red-400/20" : ""
        }`}
      />
      {complete && !valid ? (
        <span className="text-xs font-normal text-red-200/90">Horário inválido.</span>
      ) : null}
    </FieldShell>
  );
}
