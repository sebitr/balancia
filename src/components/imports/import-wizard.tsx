"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  CheckCircle2,
  ChevronRight,
  TriangleAlert,
  Upload,
} from "lucide-react";
import { BusyLabel } from "@/components/ui/busy-label";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  commitImportAction,
  stageImportAction,
} from "@/modules/imports/actions";
import { MAX_IMPORT_BYTES } from "@/modules/imports/limits";
import type { ImportPreview, ImportReport } from "@/modules/imports/service";
import { cn } from "@/lib/utils";

const CREATE_PARTICIPANT = "__create__";
/** The reader's answer that they are nobody in the file. */
const NOT_IN_FILE = "__none__";

/**
 * Import wizard: upload → preview → map people → import → report.
 *
 * The same four steps whatever the file is — a Balancia backup goes through
 * the participant mapping exactly as another app's export does, because a
 * restore into a group that already has people is a mapping question too.
 *
 * The preview step is where the user sees exactly what will happen, including
 * rows that will be skipped because they were already imported. Committing is
 * safe to retry: nothing already imported is written twice.
 */
export function ImportWizard({ groupId }: { groupId: string }) {
  const router = useRouter();
  const t = useTranslations("importWizard");
  /** Bolds the figure inside a count message. */
  const bold = (chunks: React.ReactNode) => <strong>{chunks}</strong>;
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [report, setReport] = useState<ImportReport | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const youSelect = useRef<HTMLSelectElement>(null);
  const [notInFile, setNotInFile] = useState(false);
  const [unanswered, setUnanswered] = useState(false);

  /*
   * Asked only when no name in the file is spelled as the reader's is here.
   * Left to the list below, where every unmatched name starts as somebody new,
   * they would be in the group twice and their history on the other one.
   *
   * The answer is read off the list rather than kept beside it, so the two
   * cannot disagree.
   */
  const you = preview?.you ?? null;
  const asksWhoYouAre =
    preview !== null &&
    you !== null &&
    preview.sourceParticipants.length > 0 &&
    !Object.values(preview.suggestedMapping).includes(you.id);
  const youInFile =
    preview?.sourceParticipants.find((name) => mapping[name] === you?.id) ??
    (notInFile ? NOT_IN_FILE : "");

  const answerWhoYouAre = (answer: string) => {
    if (!you) return;
    setUnanswered(false);
    setNotInFile(answer === NOT_IN_FILE);
    setMapping((current) => {
      const next = { ...current };
      for (const name of Object.keys(next)) {
        if (next[name] === you.id) next[name] = CREATE_PARTICIPANT;
      }
      if (Object.hasOwn(next, answer)) next[answer] = you.id;
      return next;
    });
  };

  const onUpload = async (formData: FormData) => {
    setError(null);
    setReport(null);
    setPending(true);
    try {
      const result = await stageImportAction(groupId, formData);
      if (!result.ok || !result.data) {
        setError(result.error ?? t("readFailed"));
        return;
      }
      setPreview(result.data);
      // Start from the suggested matches; unmatched names default to "create".
      const initial: Record<string, string> = {};
      for (const name of result.data.sourceParticipants) {
        initial[name] =
          result.data.suggestedMapping[name] ?? CREATE_PARTICIPANT;
      }
      const { you: reader } = result.data;
      if (reader?.likely) initial[reader.likely] = reader.id;
      setMapping(initial);
      setNotInFile(false);
      setUnanswered(false);
    } catch {
      // The request itself failed — the connection, or the framework refusing
      // it — so there is no result to read an error from.
      setError(t("readFailed"));
    } finally {
      setPending(false);
    }
  };

  /**
   * A file past the ceiling is refused the moment it is chosen. Sent, it would
   * never reach the import: the framework drops an oversized action body with
   * an error of its own, which says nothing a person could act on. Clearing
   * the field is what keeps it from being sent anyway — the input is required.
   */
  const onFileChosen = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file && file.size > MAX_IMPORT_BYTES) {
      setError(t("tooLarge", { limit: MAX_IMPORT_BYTES / 1_000_000 }));
      event.target.value = "";
      setFileName(null);
    } else {
      setError(null);
      setFileName(file?.name ?? null);
    }
  };

  const onCommit = async () => {
    if (!preview) return;
    if (asksWhoYouAre && youInFile === "") {
      setUnanswered(true);
      youSelect.current?.focus();
      return;
    }
    setError(null);
    setPending(true);
    try {
      const result = await commitImportAction(
        groupId,
        preview.importRunId,
        mapping,
      );
      if (!result.ok || !result.data) {
        setError(result.error ?? t("commitFailed"));
        return;
      }
      setReport(result.data);
      toast.success(t("finished"));
      router.refresh();
    } catch {
      setError(t("commitFailed"));
    } finally {
      setPending(false);
    }
  };

  if (report) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <CheckCircle2
              aria-hidden="true"
              className="size-5 text-positive-ink"
            />
            {t("completeTitle")}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <ul className="space-y-1">
            <li>{t.rich("imported", { b: () => bold(report.imported) })}</li>
            <li>{t.rich("skipped", { b: () => bold(report.skipped) })}</li>
            {report.failed > 0 && (
              <li className="text-destructive-ink">
                {t.rich("failed", { b: () => bold(report.failed) })}
              </li>
            )}
            {report.participantsCreated > 0 && (
              <li>
                {t.rich("peopleAdded", {
                  count: report.participantsCreated,
                  b: () => bold(report.participantsCreated),
                })}
              </li>
            )}
          </ul>
          <div className="flex flex-wrap gap-3">
            <Button render={<Link href={`/groups/${groupId}`} />}>
              {t("toGroup")}
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                setPreview(null);
                setReport(null);
              }}
            >
              {t("another")}
            </Button>
          </div>
        </CardContent>
      </Card>
    );
  }

  if (preview) {
    return (
      <div className="space-y-4">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              {t("previewTitle", { fileName: preview.fileName })}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div className="flex flex-wrap gap-2">
              <Badge variant="secondary">
                {t("expenseCount", { count: preview.expenseCount })}
              </Badge>
              <Badge variant="secondary">
                {t("settlementCount", { count: preview.settlementCount })}
              </Badge>
              {preview.duplicateCount > 0 && (
                <Badge variant="outline">
                  {t("duplicateCount", { count: preview.duplicateCount })}
                </Badge>
              )}
              {preview.currencies.map((currency) => (
                <Badge key={currency} variant="outline">
                  {currency}
                </Badge>
              ))}
            </div>

            {preview.warnings.length > 0 && (
              <Alert>
                <TriangleAlert aria-hidden="true" />
                <AlertTitle>
                  {t("warningsTitle", { count: preview.warnings.length })}
                </AlertTitle>
                <AlertDescription>
                  <ul className="mt-2 space-y-1">
                    {preview.warnings.slice(0, 8).map((warning, index) => (
                      <li key={index} className="text-xs">
                        {warning.rowNumber
                          ? t("warningRow", { row: warning.rowNumber })
                          : ""}
                        {t(`warnings.${warning.code}`, warning.params)}
                      </li>
                    ))}
                    {preview.warnings.length > 8 && (
                      <li className="text-xs">
                        {t("andMore", { count: preview.warnings.length - 8 })}
                      </li>
                    )}
                  </ul>
                </AlertDescription>
              </Alert>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t("matchTitle")}</CardTitle>
            <p className="text-sm text-muted-foreground">{t("matchHelp")}</p>
          </CardHeader>
          <CardContent>
            {asksWhoYouAre && (
              <div className="mb-3 space-y-1.5 rounded-lg bg-wash-2 p-3">
                <Label htmlFor="import-you">{t("whoAreYou")}</Label>
                <select
                  ref={youSelect}
                  id="import-you"
                  value={youInFile}
                  onChange={(event) => answerWhoYouAre(event.target.value)}
                  aria-invalid={unanswered}
                  aria-describedby="import-you-help"
                  className="h-9 w-full rounded-md border border-input bg-background px-3 text-base focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none aria-invalid:border-destructive md:text-sm"
                >
                  <option value="" disabled>
                    {t("chooseYou")}
                  </option>
                  {preview.sourceParticipants.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                  <option value={NOT_IN_FILE}>{t("notInFile")}</option>
                </select>
                <p
                  id="import-you-help"
                  role={unanswered ? "alert" : undefined}
                  className={cn(
                    "text-xs",
                    unanswered
                      ? "text-destructive-ink"
                      : "text-muted-foreground",
                  )}
                >
                  {unanswered ? t("whoAreYouRequired") : t("whoAreYouHelp")}
                </p>
              </div>
            )}
            <ul className="divide-y">
              {preview.sourceParticipants.map((sourceName) => (
                <li
                  key={sourceName}
                  className="flex flex-wrap items-center justify-between gap-3 py-3"
                >
                  <Label htmlFor={`map-${sourceName}`} className="font-normal">
                    {sourceName}
                  </Label>
                  <select
                    id={`map-${sourceName}`}
                    value={mapping[sourceName] ?? CREATE_PARTICIPANT}
                    onChange={(event) =>
                      setMapping((current) => ({
                        ...current,
                        [sourceName]: event.target.value,
                      }))
                    }
                    className="h-9 min-w-48 rounded-md border border-input bg-background px-3 text-base focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none md:text-sm"
                  >
                    <option value={CREATE_PARTICIPANT}>{t("addAsNew")}</option>
                    {preview.groupParticipants.map((participant) => (
                      <option key={participant.id} value={participant.id}>
                        {participant.displayName}
                      </option>
                    ))}
                  </select>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>

        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        <div className="flex gap-3">
          <Button onClick={() => void onCommit()} disabled={pending}>
            <BusyLabel busy={pending}>
              {t("importRows", {
                count: preview.rowsTotal - preview.duplicateCount,
              })}
            </BusyLabel>
          </Button>
          <Button
            variant="outline"
            onClick={() => setPreview(null)}
            disabled={pending}
          >
            {t("differentFile")}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <form action={onUpload} className="space-y-4 rounded-lg border p-4">
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        <div className="space-y-2">
          <Label id="import-file-label" htmlFor="import-file">
            {t("fileLabel")}
          </Label>
          {/*
           * The browser's own file control writes "Choose file / No file
           * chosen" in the browser's language, whatever the app is set to.
           * It stays in the form, visually hidden, to carry the file and the
           * `required` check; a button says the same thing in ours.
           */}
          <input
            ref={fileInput}
            id="import-file"
            name="file"
            type="file"
            accept=".csv,.json"
            required
            onChange={onFileChosen}
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
          />
          <div
            role="group"
            aria-labelledby="import-file-label"
            className="flex min-w-0 flex-wrap items-center gap-3"
          >
            <Button
              type="button"
              variant="secondary"
              aria-describedby="import-file-name"
              onClick={() => fileInput.current?.click()}
            >
              {t("chooseFile")}
            </Button>
            <span
              id="import-file-name"
              className="min-w-0 truncate text-sm text-muted-foreground"
            >
              {fileName ?? t("noFileChosen")}
            </span>
          </div>
          <p className="text-xs text-muted-foreground">
            {t("fileHelp", { limit: MAX_IMPORT_BYTES / 1_000_000 })}
          </p>
        </div>

        <Button type="submit" disabled={pending}>
          <BusyLabel busy={pending} icon={<Upload aria-hidden="true" />}>
            {t("read")}
          </BusyLabel>
        </Button>
      </form>

      <ExportInstructions />
    </div>
  );
}

/**
 * Where the file comes from is the step people get stuck on, so the
 * instructions live next to the upload rather than in the docs. Collapsed by
 * default: anyone who already has the export should not have to scroll past it.
 *
 * Balancia's own backup goes first — it is the shortest answer, and the one
 * somebody restoring their own data is looking for.
 */
function ExportInstructions() {
  const t = useTranslations("importWizard.guide");
  const b = (chunks: React.ReactNode) => (
    <strong className="font-medium text-foreground">{chunks}</strong>
  );

  return (
    <details className="group rounded-lg border">
      {/* Safari keeps its own disclosure triangle unless it is hidden explicitly. */}
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg px-4 py-3 text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90"
        />
        {t("summary")}
      </summary>

      <div className="space-y-4 border-t px-4 py-3 text-sm">
        <section className="space-y-2">
          <h3 className="font-medium">{t("balancia")}</h3>
          <p className="text-muted-foreground">
            {t.rich("balanciaHow", { b })}
          </p>
          <p className="text-xs text-muted-foreground">{t("balanciaNot")}</p>
        </section>

        <section className="space-y-2">
          <h3 className="font-medium">{t("csv")}</h3>
          <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
            <li>
              {t.rich("csvSignIn", {
                link: (chunks) => (
                  <a
                    href="https://secure.splitwise.com"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-medium text-foreground underline underline-offset-4"
                  >
                    {chunks}
                  </a>
                ),
              })}
            </li>
            <li>{t("csvOpen")}</li>
            <li>{t.rich("csvExport", { b })}</li>
            <li>{t("csvUpload")}</li>
          </ol>
          <p className="text-xs text-muted-foreground">{t("csvOne")}</p>
        </section>

        <section className="space-y-2">
          <h3 className="font-medium">{t("json")}</h3>
          <p className="text-muted-foreground">{t("jsonHow")}</p>
        </section>

        <section className="space-y-2">
          <h3 className="font-medium">{t("spliit")}</h3>
          <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
            <li>{t("spliitOpen")}</li>
            <li>{t.rich("spliitExport", { b })}</li>
            <li>{t("spliitUpload")}</li>
          </ol>
          <p className="text-xs text-muted-foreground">{t("spliitNot")}</p>
        </section>

        <p className="text-xs text-muted-foreground">{t("safe")}</p>
      </div>
    </details>
  );
}
