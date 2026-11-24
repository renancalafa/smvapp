"use client";

import { useActionState, useState, type FormEvent } from "react";
import { BrDateField, BrTimeField } from "@/components/br-datetime-fields";
import { FormError, SubmitButton, TextField } from "@/components/form-fields";
import { timezoneDisplayLabel } from "@/domain/finance/timezones";
import { civilDateInZone } from "@/domain/time/zoned";
import {
  darkBody,
  darkBtnGhost,
  darkBtnSecondary,
  darkCardPad,
  darkMuted,
  darkTitleMd,
} from "@/lib/ui/dark-surfaces";
import { createExtraordinarySessionAction } from "@/server/modules/sessions/actions";
import {
  DEFAULT_EXTRAORDINARY_VENUE,
  formatCivilDateBr,
  parseExtraordinaryForm,
  readExtraordinaryFormValues,
  validateExtraordinaryDateTimeFields,
} from "@/server/modules/sessions/extraordinary-input";

function todayBrInZone(timeZone: string): string {
  return formatCivilDateBr(civilDateInZone(new Date(), timeZone));
}

function nowMinuteInZone(timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date());
  const hour = parts.find((part) => part.type === "hour")?.value ?? "00";
  const minute = parts.find((part) => part.type === "minute")?.value ?? "00";
  return `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`;
}

export function CreateExtraordinaryForm({
  timeZone,
  defaultMaxPlayers,
}: {
  timeZone: string;
  defaultMaxPlayers: number;
}) {
  const [state, formAction, pending] = useActionState(createExtraordinarySessionAction, undefined);
  const [open, setOpen] = useState(false);
  const [registrationMode, setRegistrationMode] = useState("immediate");
  const [clientError, setClientError] = useState<string | null>(null);
  const values = state?.status === "error" ? state.values : undefined;
  const defaultDate = todayBrInZone(timeZone);
  const defaultPriorityTime = nowMinuteInZone(timeZone);
  const zoneLabel = timezoneDisplayLabel(timeZone);

  function validateBeforeSubmit(event: FormEvent<HTMLFormElement>) {
    setClientError(null);
    const formData = new FormData(event.currentTarget);
    const formValues = readExtraordinaryFormValues(formData);
    const fieldError = validateExtraordinaryDateTimeFields(formValues);
    if (fieldError) {
      event.preventDefault();
      setClientError(fieldError);
      return;
    }
    const parsed = parseExtraordinaryForm(formValues, timeZone);
    if (!parsed.ok) {
      event.preventDefault();
      setClientError(parsed.error);
    }
  }

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className={`w-full ${darkBtnSecondary}`}>
        Criar sessão extraordinária
      </button>
    );
  }

  return (
    <form
      action={formAction}
      onSubmit={validateBeforeSubmit}
      className={`flex flex-col gap-3 ${darkCardPad}`}
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className={darkTitleMd}>Sessão extraordinária</h2>
          <p className={darkMuted}>
            Treino manual para testar lista, sorteio, votação e Ao Vivo. Datas no fuso {zoneLabel} (
            {timeZone}). Digite só números — data dd/mm/aaaa e horário 24h (HH:mm).
          </p>
        </div>
        <button type="button" onClick={() => setOpen(false)} className={darkBtnGhost}>
          Fechar
        </button>
      </div>

      <BrDateField
        label="Data"
        name="date"
        required
        defaultValue={values?.date || defaultDate}
        hint="Ex.: 24/11/2026"
      />
      <div className="grid grid-cols-2 gap-3">
        <BrTimeField
          label="Início"
          name="startTime"
          required
          defaultValue={values?.startTime || "20:00"}
          hint="24h — ex.: 20:00"
        />
        <BrTimeField
          label="Término"
          name="endTime"
          required
          defaultValue={values?.endTime || "21:30"}
          hint="24h — ex.: 21:30"
        />
      </div>
      <TextField
        label="Local / nome"
        name="venueName"
        maxLength={80}
        defaultValue={values?.venueName || DEFAULT_EXTRAORDINARY_VENUE}
        hint='Padrão: "Treino".'
      />
      <TextField
        label="Máximo de jogadores"
        name="maxPlayers"
        type="number"
        min={1}
        max={40}
        required
        defaultValue={values?.maxPlayers || String(defaultMaxPlayers)}
      />

      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-medium text-white/75">Abertura da lista</legend>
        <label className={`flex min-h-11 items-center gap-2 ${darkBody}`}>
          <input
            type="radio"
            name="registrationMode"
            value="immediate"
            checked={(values?.registrationMode || registrationMode) === "immediate"}
            onChange={() => setRegistrationMode("immediate")}
            className="accent-smv-gold"
          />
          Imediatamente
        </label>
        <label className={`flex min-h-11 items-center gap-2 ${darkBody}`}>
          <input
            type="radio"
            name="registrationMode"
            value="scheduled"
            checked={(values?.registrationMode || registrationMode) === "scheduled"}
            onChange={() => setRegistrationMode("scheduled")}
            className="accent-smv-gold"
          />
          Em data/hora específica
        </label>
        {(values?.registrationMode || registrationMode) === "scheduled" && (
          <div className="grid grid-cols-2 gap-3">
            <BrDateField
              label="Data de abertura"
              name="registrationDate"
              required
              defaultValue={values?.registrationDate || defaultDate}
            />
            <BrTimeField
              label="Hora de abertura"
              name="registrationTime"
              required
              defaultValue={values?.registrationTime || defaultPriorityTime}
              hint="24h"
            />
          </div>
        )}
      </fieldset>

      <div className="grid grid-cols-2 gap-3">
        <BrDateField
          label="Prazo mensalistas (data)"
          name="priorityDate"
          required
          defaultValue={values?.priorityDate || defaultDate}
          hint="Prioridade dos mensalistas até este instante."
        />
        <BrTimeField
          label="Prazo mensalistas (hora)"
          name="priorityTime"
          required
          defaultValue={values?.priorityTime || defaultPriorityTime}
          hint="24h"
        />
      </div>

      <FormError
        message={clientError ?? (state?.status === "error" ? state.error : undefined)}
      />
      <SubmitButton pending={pending} label="Criar sessão extraordinária" pendingLabel="Criando…" />
    </form>
  );
}
