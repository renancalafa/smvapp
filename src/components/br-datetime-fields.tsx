"use client";

import { useState, type InputHTMLAttributes, type ReactNode } from "react";
import { darkControl, darkHint, darkLabel } from "@/lib/ui/dark-surfaces";
import {
  isCompleteBrDateMask,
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

  const [invalid, setInvalid] = useState(false);

  return (
    <FieldShell label={label} hint={hint}>
      <input
        {...rest}
        name={name}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        spellCheck={false}
        placeholder="HH:mm"
        title="Horário 24h (HH:mm)"
        pattern="(?:[01][0-9]|2[0-3]):?[0-5][0-9]"
        required={required}
        disabled={disabled}
        value={value}
        aria-invalid={invalid}
        onChange={(event) => {
          const input = event.currentTarget;
          const next = input.value;
          if (next.length > 5 || next.replace(":", "").length > 4 || !/^\d*(?::\d*)?$/.test(next)) {
            // Keep the caret anchored to the unchanged text to its right.
            const suffixLength = next.length - (input.selectionEnd ?? next.length);
            const caret = Math.max(0, value.length - suffixLength);
            input.value = value;
            input.setSelectionRange(caret, caret);
            return;
          }
          setValue(next);
          setInvalid(false);
        }}
        onInvalid={() => setInvalid(true)}
        onBlur={(event) => {
          const raw = event.currentTarget.value.trim();
          const minute = parseMinuteOfDay(raw);
          setInvalid(raw !== "" && minute === null);
          if (minute !== null) {
            setValue(`${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`);
          } else {
            setValue(raw);
          }
          rest.onBlur?.(event);
        }}
        className={`${darkControl}${className ? ` ${className}` : ""}${
          invalid ? " border-red-400/50 focus:border-red-400/70 focus:ring-red-400/20" : ""
        }`}
      />
      {invalid ? (
        <span className="text-xs font-normal text-red-200/90">Horário inválido.</span>
      ) : null}
    </FieldShell>
  );
}
