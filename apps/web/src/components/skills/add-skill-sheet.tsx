"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  FileCode2,
  FileText,
  FolderUp,
  Loader2,
  Plus,
  RotateCcw,
  Sparkles,
  Upload,
  X,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { ProviderId, ProviderInfo } from "@/lib/skills/discover";
import {
  MAX_EXTRA_FILES,
  MAX_EXTRA_FILE_BYTES,
  MAX_SKILL_CONTENT_BYTES,
  MAX_TOTAL_SKILL_BYTES,
  buildSkillMarkdown,
  estimateSkillTokens,
  isValidSkillSlug,
  lintSkillFrontmatter,
  normalizeSkillSlug,
  parseSkillFrontmatter,
  validateExtraFilePath,
  type SkillExtraFileInput,
} from "@/lib/skills/format";
import { cn } from "@/lib/utils";

export type SyncableProviderId =
  | "claude"
  | "codex"
  | "antigravity"
  | "agents"
  | "cursor"
  | "opencode";

export interface AddSkillCreatedResult {
  skillName: string;
  createdCount: number;
  skippedCount: number;
  errorCount: number;
  errorMessages?: string[];
  skillId: string;
}

interface AddSkillSheetProps {
  providers: ProviderInfo[];
  providerColors: Record<ProviderId, string>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (result: AddSkillCreatedResult) => void;
}

type CreationMode = "guided" | "raw" | "upload";

const SYNCABLE_PROVIDER_ORDER: readonly SyncableProviderId[] = [
  "agents",
  "claude",
  "codex",
  "antigravity",
  "cursor",
  "opencode",
];

const FALLBACK_PROVIDER_LABELS: Record<SyncableProviderId, string> = {
  agents: "Shared (~/.agents)",
  claude: "Claude Code",
  codex: "Codex",
  antigravity: "Antigravity",
  cursor: "Cursor",
  opencode: "OpenCode",
};

const BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".bmp",
  ".tiff",
  ".pdf",
  ".zip",
  ".tar",
  ".gz",
  ".tgz",
  ".bz2",
  ".xz",
  ".7z",
  ".rar",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".bin",
  ".wasm",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".eot",
  ".mp3",
  ".mp4",
  ".mov",
  ".wav",
  ".ogg",
  ".webm",
  ".db",
  ".sqlite",
  ".sqlite3",
  ".pyc",
  ".class",
  ".o",
  ".a",
]);

const IGNORED_PATH_SEGMENTS = new Set([
  ".git",
  "node_modules",
  ".trash",
  ".ds_store",
  "thumbs.db",
]);

const TEXTAREA_CLASS =
  "w-full min-w-0 rounded-lg border border-input bg-transparent px-3 py-2 font-mono text-xs leading-relaxed transition-colors outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:bg-input/30 dark:disabled:bg-input/80 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getUtf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function isLikelyBinaryFilename(path: string): boolean {
  const lower = path.toLowerCase();
  const dot = lower.lastIndexOf(".");
  if (dot < 0) return false;
  return BINARY_EXTENSIONS.has(lower.slice(dot));
}

function isIgnoredSegment(segment: string): boolean {
  const lower = segment.toLowerCase();
  return (
    IGNORED_PATH_SEGMENTS.has(lower) ||
    lower.startsWith(".hx-stage-") ||
    lower.startsWith(".hx-backup-")
  );
}

async function decodeUtf8TextFile(
  file: File,
): Promise<{ ok: true; text: string; byteLength: number } | { ok: false; reason: string }> {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0) {
      return { ok: false, reason: "contains binary null bytes" };
    }
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { ok: true, text, byteLength: bytes.byteLength };
  } catch {
    return { ok: false, reason: "is not valid UTF-8 text" };
  }
}

function getDefaultSelectedProviders(
  providers: ProviderInfo[],
): SyncableProviderId[] {
  const syncable = providers.filter(
    (p): p is ProviderInfo & { id: SyncableProviderId } => p.id !== "workspace",
  );
  const agents = syncable.find((p) => p.id === "agents" && p.detected);
  if (agents) return ["agents"];
  const firstDetected = syncable.find((p) => p.detected);
  if (firstDetected) return [firstDetected.id];
  return ["agents"];
}

function SlugField({
  id,
  slug,
  slugEdited,
  onChange,
  onResetAuto,
}: {
  id: string;
  slug: string;
  slugEdited: boolean;
  onChange: (value: string) => void;
  onResetAuto: () => void;
}) {
  const trimmed = slug.trim();
  const hasValue = trimmed.length > 0;
  const valid = isValidSkillSlug(trimmed);

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={id} className="text-xs">
          Skill folder slug
        </Label>
        {slugEdited ? (
          <button
            type="button"
            onClick={onResetAuto}
            className="inline-flex items-center gap-1 rounded text-[11px] text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <RotateCcw aria-hidden="true" className="size-2.5" />
            Auto-derive
          </button>
        ) : null}
      </div>
      <Input
        id={id}
        value={slug}
        onChange={(e) => onChange(e.target.value)}
        placeholder="e.g. file-pr"
        aria-invalid={hasValue && !valid}
        className="font-mono text-xs"
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
      />
      {hasValue && !valid ? (
        <p className="text-[11px] text-destructive">
          Use lowercase letters, numbers, hyphens, or underscores (must start
          with a letter or digit).
        </p>
      ) : (
        <p className="truncate font-mono text-[11px] text-muted-foreground">
          skills/{hasValue ? slug : "<slug>"}/SKILL.md
        </p>
      )}
    </div>
  );
}

export function AddSkillSheet({
  providers,
  providerColors,
  open,
  onOpenChange,
  onCreated,
}: AddSkillSheetProps) {
  const [mode, setMode] = useState<CreationMode>("guided");

  // Slug state shared across modes; auto-derived unless edited manually.
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);

  // Guided mode state
  const [guidedName, setGuidedName] = useState("");
  const [guidedDescription, setGuidedDescription] = useState("");
  const [guidedBody, setGuidedBody] = useState("");
  const [showGuidedPreview, setShowGuidedPreview] = useState(true);

  // Raw mode state
  const [rawContent, setRawContent] = useState("");

  // Upload mode state
  const [uploadContent, setUploadContent] = useState("");
  const [uploadExtraFiles, setUploadExtraFiles] = useState<SkillExtraFileInput[]>(
    [],
  );
  const [uploadFolderName, setUploadFolderName] = useState("");
  const [uploadWarnings, setUploadWarnings] = useState<string[]>([]);
  const [readingFiles, setReadingFiles] = useState(false);

  // Target providers & submission state
  const [selectedProviders, setSelectedProviders] = useState<
    SyncableProviderId[]
  >(() => getDefaultSelectedProviders(providers));
  const [overwrite, setOverwrite] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<{
    message: string;
    hint?: string;
    details?: string[];
  } | null>(null);

  const singleFileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  const syncableProviderOptions = useMemo(() => {
    const byId = new Map(providers.map((p) => [p.id, p]));
    return SYNCABLE_PROVIDER_ORDER.map((id) => {
      const info = byId.get(id);
      return {
        id,
        label: info?.label ?? FALLBACK_PROVIDER_LABELS[id],
        detected: info?.detected ?? false,
        skillCount: info?.skillCount ?? 0,
      };
    });
  }, [providers]);

  const detectedSyncableIds = useMemo(
    () => syncableProviderOptions.filter((p) => p.detected).map((p) => p.id),
    [syncableProviderOptions],
  );

  const allDetectedSelected =
    detectedSyncableIds.length > 0 &&
    detectedSyncableIds.every((id) => selectedProviders.includes(id));

  const resetForm = useCallback(() => {
    setMode("guided");
    setSlug("");
    setSlugEdited(false);
    setGuidedName("");
    setGuidedDescription("");
    setGuidedBody("");
    setShowGuidedPreview(true);
    setRawContent("");
    setUploadContent("");
    setUploadExtraFiles([]);
    setUploadFolderName("");
    setUploadWarnings([]);
    setReadingFiles(false);
    setSelectedProviders(getDefaultSelectedProviders(providers));
    setOverwrite(false);
    setSubmitting(false);
    setSubmitError(null);
  }, [providers]);

  // Re-initialize default target providers whenever the sheet opens fresh.
  const prevOpenRef = useRef(open);
  useEffect(() => {
    if (open && !prevOpenRef.current) {
      setSelectedProviders(getDefaultSelectedProviders(providers));
      setSubmitError(null);
    }
    prevOpenRef.current = open;
  }, [open, providers]);

  // Safely apply the non-standard webkitdirectory attribute when Upload tab mounts.
  useEffect(() => {
    const el = folderInputRef.current;
    if (!el) return;
    el.webkitdirectory = true;
    el.setAttribute("webkitdirectory", "");
  }, [mode, open]);

  const deriveSlugForMode = useCallback(
    (
      targetMode: CreationMode,
      overrides?: {
        guidedName?: string;
        rawContent?: string;
        uploadFolderName?: string;
        uploadContent?: string;
      },
    ): string => {
      if (targetMode === "guided") {
        return normalizeSkillSlug(overrides?.guidedName ?? guidedName);
      }
      if (targetMode === "raw") {
        const text = overrides?.rawContent ?? rawContent;
        const parsed = parseSkillFrontmatter(text, "");
        return normalizeSkillSlug(parsed.name);
      }
      const folder = overrides?.uploadFolderName ?? uploadFolderName;
      if (folder) return normalizeSkillSlug(folder);
      const text = overrides?.uploadContent ?? uploadContent;
      const parsed = parseSkillFrontmatter(text, "");
      return normalizeSkillSlug(parsed.name);
    },
    [guidedName, rawContent, uploadContent, uploadFolderName],
  );

  function handleModeChange(next: string) {
    const nextMode = next as CreationMode;
    setMode(nextMode);
    setSubmitError(null);
    if (!slugEdited) {
      setSlug(deriveSlugForMode(nextMode));
    }
  }

  function handleSlugInput(value: string) {
    setSlugEdited(true);
    setSlug(value);
    setSubmitError(null);
  }

  function handleResetSlugAuto() {
    setSlugEdited(false);
    setSlug(deriveSlugForMode(mode));
    setSubmitError(null);
  }

  function handleGuidedNameChange(value: string) {
    setGuidedName(value);
    setSubmitError(null);
    if (!slugEdited) {
      setSlug(normalizeSkillSlug(value));
    }
  }

  function handleRawContentChange(value: string) {
    setRawContent(value);
    setSubmitError(null);
    if (!slugEdited) {
      const parsed = parseSkillFrontmatter(value, "");
      setSlug(normalizeSkillSlug(parsed.name));
    }
  }

  function handleUploadContentChange(value: string) {
    setUploadContent(value);
    setSubmitError(null);
    if (!slugEdited && !uploadFolderName) {
      const parsed = parseSkillFrontmatter(value, "");
      setSlug(normalizeSkillSlug(parsed.name));
    }
  }

  async function handleSingleSkillFile(
    event: React.ChangeEvent<HTMLInputElement>,
  ) {
    const file = event.target.files?.[0];
    if (!file) return;
    setReadingFiles(true);
    setSubmitError(null);
    const warnings: string[] = [];

    try {
      if (file.size > MAX_SKILL_CONTENT_BYTES) {
        warnings.push(
          `File "${file.name}" (${formatBytes(file.size)}) exceeds the ${formatBytes(MAX_SKILL_CONTENT_BYTES)} SKILL.md limit.`,
        );
        setUploadWarnings(warnings);
        return;
      }

      const decoded = await decodeUtf8TextFile(file);
      if (!decoded.ok) {
        warnings.push(`Skipped "${file.name}": file ${decoded.reason}.`);
        setUploadWarnings(warnings);
        return;
      }

      setUploadContent(decoded.text);
      setUploadExtraFiles([]);
      setUploadFolderName("");
      setUploadWarnings([]);

      const parsed = parseSkillFrontmatter(decoded.text, "");
      const baseFileName = file.name.replace(/\.md$/i, "");
      const derived =
        normalizeSkillSlug(parsed.name) ||
        (baseFileName.toLowerCase() !== "skill"
          ? normalizeSkillSlug(baseFileName)
          : "");
      if (derived && (!slugEdited || !slug)) {
        setSlug(derived);
      }
    } finally {
      event.target.value = "";
      setReadingFiles(false);
    }
  }

  async function handleFolderFiles(event: React.ChangeEvent<HTMLInputElement>) {
    const fileList = event.target.files;
    if (!fileList || fileList.length === 0) return;
    setReadingFiles(true);
    setSubmitError(null);

    try {
      const files = Array.from(fileList);
      const splitPaths = files.map((file) => {
        const raw = file.webkitRelativePath || file.name;
        return raw.replace(/\\/g, "/").split("/").filter(Boolean);
      });

      const firstSegment = splitPaths[0]?.[0] ?? "";
      const hasSharedRoot =
        firstSegment.length > 0 &&
        splitPaths.every((segs) => segs.length >= 2 && segs[0] === firstSegment);
      const rootFolder = hasSharedRoot ? firstSegment : "";

      let ignoredSystemCount = 0;
      let skippedLimitCount = 0;
      const warnings: string[] = [];
      let skillMdContent: string | null = null;
      let skillMdExactMatch = false;
      let skillMdBytes = 0;
      const candidateExtras: Array<SkillExtraFileInput & { byteLength: number }> =
        [];
      const seenExtraPaths = new Set<string>();

      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const segments = splitPaths[i];
        const relSegments = hasSharedRoot ? segments.slice(1) : segments;
        if (relSegments.length === 0) continue;

        if (relSegments.some((seg) => isIgnoredSegment(seg))) {
          ignoredSystemCount++;
          continue;
        }

        const relPath = relSegments.join("/");

        if (relPath.toLowerCase() === "skill.md") {
          if (file.size > MAX_SKILL_CONTENT_BYTES) {
            warnings.push(
              `Skipped ${relPath} (${formatBytes(file.size)} exceeds ${formatBytes(MAX_SKILL_CONTENT_BYTES)} limit).`,
            );
            continue;
          }
          const decoded = await decodeUtf8TextFile(file);
          if (!decoded.ok) {
            warnings.push(`Skipped ${relPath}: file ${decoded.reason}.`);
            continue;
          }
          if (skillMdContent === null || (!skillMdExactMatch && relPath === "SKILL.md")) {
            skillMdContent = decoded.text;
            skillMdExactMatch = relPath === "SKILL.md";
            skillMdBytes = decoded.byteLength;
          }
          continue;
        }

        const validation = validateExtraFilePath(relPath);
        if (!validation.ok) {
          warnings.push(validation.message);
          continue;
        }

        const extraKey = validation.normalized.toLowerCase();
        if (seenExtraPaths.has(extraKey)) {
          warnings.push(`Skipped duplicate path: ${validation.normalized}`);
          continue;
        }
        seenExtraPaths.add(extraKey);

        if (isLikelyBinaryFilename(validation.normalized)) {
          warnings.push(`Skipped binary file: ${validation.normalized}`);
          continue;
        }

        if (file.size > MAX_EXTRA_FILE_BYTES) {
          warnings.push(
            `Skipped oversized file (${formatBytes(file.size)} > ${formatBytes(MAX_EXTRA_FILE_BYTES)}): ${validation.normalized}`,
          );
          continue;
        }

        if (candidateExtras.length >= MAX_EXTRA_FILES) {
          skippedLimitCount++;
          continue;
        }

        const decoded = await decodeUtf8TextFile(file);
        if (!decoded.ok) {
          warnings.push(
            `Skipped ${validation.normalized}: file ${decoded.reason}.`,
          );
          continue;
        }

        candidateExtras.push({
          relativePath: validation.normalized,
          content: decoded.text,
          byteLength: decoded.byteLength,
        });
      }

      // Enforce total byte budget across SKILL.md + companion files.
      let runningTotal = skillMdBytes;
      const acceptedExtras: SkillExtraFileInput[] = [];
      let droppedForTotalBudget = 0;

      for (const extra of candidateExtras) {
        if (runningTotal + extra.byteLength > MAX_TOTAL_SKILL_BYTES) {
          droppedForTotalBudget++;
          continue;
        }
        runningTotal += extra.byteLength;
        acceptedExtras.push({
          relativePath: extra.relativePath,
          content: extra.content,
        });
      }

      if (ignoredSystemCount > 0) {
        warnings.unshift(
          `Ignored ${ignoredSystemCount} system/hidden file${ignoredSystemCount === 1 ? "" : "s"} (.git, node_modules, .DS_Store, etc.).`,
        );
      }
      if (skippedLimitCount > 0) {
        warnings.push(
          `Skipped ${skippedLimitCount} extra file${skippedLimitCount === 1 ? "" : "s"} past the ${MAX_EXTRA_FILES}-file limit.`,
        );
      }
      if (droppedForTotalBudget > 0) {
        warnings.push(
          `Skipped ${droppedForTotalBudget} extra file${droppedForTotalBudget === 1 ? "" : "s"} to stay within the ${formatBytes(MAX_TOTAL_SKILL_BYTES)} total skill limit.`,
        );
      }
      if (skillMdContent === null) {
        warnings.push(
          "No SKILL.md found at the root of the selected folder. You can paste or write SKILL.md below.",
        );
      }

      setUploadFolderName(rootFolder);
      setUploadContent(skillMdContent ?? "");
      setUploadExtraFiles(acceptedExtras);
      setUploadWarnings(warnings);

      const parsed = skillMdContent
        ? parseSkillFrontmatter(skillMdContent, "")
        : { name: "", description: null };
      const derived =
        normalizeSkillSlug(rootFolder) || normalizeSkillSlug(parsed.name);
      if (derived && (!slugEdited || !slug)) {
        setSlug(derived);
      }
    } finally {
      event.target.value = "";
      setReadingFiles(false);
    }
  }

  function handleClearUploadedFiles() {
    setUploadContent("");
    setUploadExtraFiles([]);
    setUploadFolderName("");
    setUploadWarnings([]);
    if (!slugEdited) {
      setSlug("");
    }
  }

  function handleRemoveExtraFile(relativePath: string) {
    setUploadExtraFiles((prev) =>
      prev.filter((f) => f.relativePath !== relativePath),
    );
  }

  function toggleProvider(id: SyncableProviderId) {
    setSubmitError(null);
    setSelectedProviders((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }

  function handleSelectAllDetected() {
    setSubmitError(null);
    if (detectedSyncableIds.length === 0) return;
    if (allDetectedSelected) {
      setSelectedProviders((prev) =>
        prev.filter((id) => !detectedSyncableIds.includes(id)),
      );
      return;
    }
    setSelectedProviders((prev) => {
      const next = new Set(prev);
      for (const id of detectedSyncableIds) {
        next.add(id);
      }
      return Array.from(next);
    });
  }

  const guidedMarkdown = useMemo(
    () =>
      buildSkillMarkdown({
        name: guidedName,
        description: guidedDescription,
        body: guidedBody,
      }),
    [guidedName, guidedDescription, guidedBody],
  );

  const activeContent =
    mode === "guided"
      ? guidedMarkdown
      : mode === "raw"
        ? rawContent
        : uploadContent;

  const activeExtraFiles = useMemo(
    () => (mode === "upload" ? uploadExtraFiles : []),
    [mode, uploadExtraFiles],
  );

  const estimatedTokens = useMemo(
    () => estimateSkillTokens(activeContent),
    [activeContent],
  );

  const frontmatterIssues = useMemo(
    () => lintSkillFrontmatter(activeContent, estimatedTokens),
    [activeContent, estimatedTokens],
  );

  const contentBytes = useMemo(
    () => getUtf8ByteLength(activeContent),
    [activeContent],
  );

  const totalBytes = useMemo(
    () =>
      contentBytes +
      activeExtraFiles.reduce((sum, f) => sum + getUtf8ByteLength(f.content), 0),
    [contentBytes, activeExtraFiles],
  );

  const hasGuidedContent =
    guidedName.trim().length > 0 || guidedBody.trim().length > 0;
  const hasContent =
    mode === "guided" ? hasGuidedContent : activeContent.trim().length > 0;
  const slugValid = isValidSkillSlug(slug.trim());
  const withinSizeLimits =
    contentBytes <= MAX_SKILL_CONTENT_BYTES &&
    totalBytes <= MAX_TOTAL_SKILL_BYTES &&
    activeExtraFiles.length <= MAX_EXTRA_FILES;

  const canSubmit =
    !submitting &&
    !readingFiles &&
    slugValid &&
    hasContent &&
    withinSizeLimits &&
    selectedProviders.length > 0;

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!canSubmit) return;

    setSubmitting(true);
    setSubmitError(null);
    const trimmedSlug = slug.trim();

    try {
      const res = await fetch("/api/skills/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: trimmedSlug,
          content: activeContent,
          ...(activeExtraFiles.length > 0
            ? { extraFiles: activeExtraFiles }
            : {}),
          targetProviders: selectedProviders,
          overwrite,
        }),
      });

      const body = await res.json().catch(() => null);

      if (!res.ok) {
        const isAlreadyExists =
          res.status === 409 || body?.error?.code === "already_exists";
        const details: string[] = [];
        if (Array.isArray(body?.skipped)) {
          for (const item of body.skipped) {
            if (item?.message) {
              details.push(
                `${item.provider ? `${item.provider}: ` : ""}${item.message}`,
              );
            }
          }
        }
        if (Array.isArray(body?.errors)) {
          for (const item of body.errors) {
            if (item?.message) {
              details.push(
                `${item.provider ? `${item.provider}: ` : ""}${item.message}`,
              );
            }
          }
        }

        setSubmitError({
          message:
            body?.error?.message ??
            (isAlreadyExists
              ? `Skill "${trimmedSlug}" already exists on one or more target providers.`
              : "Could not create skill."),
          hint: isAlreadyExists
            ? 'Enable "Overwrite existing copies if already installed" below or pick a different folder slug.'
            : undefined,
          details: details.length > 0 ? details : undefined,
        });
        return;
      }

      const created = Array.isArray(body?.created) ? body.created : [];
      const skipped = Array.isArray(body?.skipped) ? body.skipped : [];
      const errors = Array.isArray(body?.errors) ? body.errors : [];

      if (created.length === 0 && errors.length > 0) {
        setSubmitError({
          message: "Could not install skill on any selected provider.",
          details: errors
            .map((e: { provider?: string; message?: string }) =>
              e?.message ? `${e.provider ? `${e.provider}: ` : ""}${e.message}` : "",
            )
            .filter(Boolean),
        });
        return;
      }

      const parsed = parseSkillFrontmatter(
        activeContent,
        typeof body?.slug === "string" ? body.slug : trimmedSlug,
      );
      const errorMessages = errors
        .map((e: { provider?: string; message?: string }) =>
          e?.message ? `${e.provider ? `${e.provider}: ` : ""}${e.message}` : "",
        )
        .filter(Boolean);
      onCreated({
        skillName: parsed.name || trimmedSlug,
        createdCount: created.length,
        skippedCount: skipped.length,
        errorCount: errors.length,
        ...(errorMessages.length > 0 ? { errorMessages } : {}),
        skillId:
          typeof body?.skillId === "string" ? body.skillId : trimmedSlug,
      });
      resetForm();
      onOpenChange(false);
    } catch {
      setSubmitError({
        message: "Could not reach server to create skill.",
      });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="flex w-full flex-col gap-0 overflow-hidden rounded-lg border-l bg-background p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-2xl"
      >
        <SheetHeader className="border-b bg-card px-5 py-4 pr-12">
          <div className="flex flex-wrap items-center gap-2">
            <SheetTitle className="flex items-center gap-2 text-base font-semibold">
              <Sparkles aria-hidden="true" className="size-4 text-primary" />
              Add new skill
            </SheetTitle>
            <Badge
              variant="secondary"
              className="rounded-lg font-mono text-[11px]"
            >
              Local-only
            </Badge>
          </div>
          <SheetDescription className="mt-1 text-xs">
            Create a <code className="font-mono">SKILL.md</code> definition or
            upload a local skill folder and install it directly into your AI
            provider directories.
          </SheetDescription>
        </SheetHeader>

        <form
          onSubmit={handleSubmit}
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
            {submitError ? (
              <div
                role="alert"
                className="space-y-1.5 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive"
              >
                <p className="font-semibold">{submitError.message}</p>
                {submitError.hint ? (
                  <p className="text-foreground/90">{submitError.hint}</p>
                ) : null}
                {submitError.details && submitError.details.length > 0 ? (
                  <ul className="list-disc space-y-0.5 pl-4 text-foreground/90">
                    {submitError.details.map((detail, idx) => (
                      <li key={idx}>{detail}</li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}

            {/* Creation Modes */}
            <Tabs value={mode} onValueChange={handleModeChange}>
              <TabsList className="h-9 w-full rounded-lg sm:w-fit">
                <TabsTrigger value="guided" className="rounded-lg px-3 text-xs">
                  <Sparkles aria-hidden="true" className="size-3.5" />
                  Guided form
                </TabsTrigger>
                <TabsTrigger value="raw" className="rounded-lg px-3 text-xs">
                  <FileCode2 aria-hidden="true" className="size-3.5" />
                  Raw SKILL.md
                </TabsTrigger>
                <TabsTrigger value="upload" className="rounded-lg px-3 text-xs">
                  <FolderUp aria-hidden="true" className="size-3.5" />
                  Upload local files
                </TabsTrigger>
              </TabsList>

              {/* Mode 1: Guided Form */}
              <TabsContent value="guided" className="mt-4 space-y-4">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="add-skill-name" className="text-xs">
                      Display name
                    </Label>
                    <Input
                      id="add-skill-name"
                      value={guidedName}
                      onChange={(e) => handleGuidedNameChange(e.target.value)}
                      placeholder="e.g. File PR"
                      className="text-xs"
                    />
                    <p className="text-[11px] text-muted-foreground">
                      Written to frontmatter <code className="font-mono">name</code>.
                    </p>
                  </div>

                  <SlugField
                    id="add-skill-slug-guided"
                    slug={slug}
                    slugEdited={slugEdited}
                    onChange={handleSlugInput}
                    onResetAuto={handleResetSlugAuto}
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="add-skill-description" className="text-xs">
                    Description
                  </Label>
                  <Input
                    id="add-skill-description"
                    value={guidedDescription}
                    onChange={(e) => {
                      setGuidedDescription(e.target.value);
                      setSubmitError(null);
                    }}
                    placeholder="When should the agent trigger this skill? e.g. Create a well-structured pull request with summary and test plan."
                    className="text-xs"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="add-skill-body" className="text-xs">
                    Instructions (Markdown)
                  </Label>
                  <textarea
                    id="add-skill-body"
                    value={guidedBody}
                    onChange={(e) => {
                      setGuidedBody(e.target.value);
                      setSubmitError(null);
                    }}
                    rows={7}
                    placeholder={
                      "# Steps\n\n1. Inspect recent commits and diff against main.\n2. Draft a concise PR title and summary.\n3. Verify checks before opening."
                    }
                    className={cn(TEXTAREA_CLASS, "min-h-[150px] resize-y")}
                  />
                </div>

                {/* Auto-generated SKILL.md preview */}
                <div className="overflow-hidden rounded-lg border bg-card">
                  <div className="flex items-center justify-between gap-2 border-b bg-muted/40 px-3 py-1.5">
                    <span className="flex items-center gap-1.5 font-mono text-[11px] font-medium text-muted-foreground">
                      <FileCode2 aria-hidden="true" className="size-3.5" />
                      Generated SKILL.md preview
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowGuidedPreview((prev) => !prev)}
                      className="text-[11px] text-muted-foreground hover:text-foreground"
                    >
                      {showGuidedPreview ? "Hide" : "Show"}
                    </button>
                  </div>
                  {showGuidedPreview ? (
                    <pre className="max-h-44 overflow-auto p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words text-foreground">
                      {guidedMarkdown}
                    </pre>
                  ) : null}
                </div>
              </TabsContent>

              {/* Mode 2: Raw SKILL.md */}
              <TabsContent value="raw" className="mt-4 space-y-4">
                <SlugField
                  id="add-skill-slug-raw"
                  slug={slug}
                  slugEdited={slugEdited}
                  onChange={handleSlugInput}
                  onResetAuto={handleResetSlugAuto}
                />

                <div className="space-y-1.5">
                  <Label htmlFor="add-skill-raw" className="text-xs">
                    Paste complete SKILL.md
                  </Label>
                  <textarea
                    id="add-skill-raw"
                    value={rawContent}
                    onChange={(e) => handleRawContentChange(e.target.value)}
                    rows={12}
                    placeholder={
                      "---\nname: file-pr\ndescription: Create a pull request from the current branch.\n---\n\n# Instructions\n\n..."
                    }
                    className={cn(TEXTAREA_CLASS, "min-h-[240px] resize-y")}
                  />
                  <p className="text-[11px] text-muted-foreground">
                    Folder slug is auto-derived from the frontmatter{" "}
                    <code className="font-mono">name</code> unless edited above.
                  </p>
                </div>
              </TabsContent>

              {/* Mode 3: Upload local files */}
              <TabsContent value="upload" className="mt-4 space-y-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <input
                    ref={singleFileInputRef}
                    type="file"
                    accept=".md,text/markdown,text/plain"
                    className="hidden"
                    onChange={handleSingleSkillFile}
                  />
                  <input
                    ref={folderInputRef}
                    type="file"
                    multiple
                    className="hidden"
                    onChange={handleFolderFiles}
                  />

                  <button
                    type="button"
                    disabled={readingFiles}
                    onClick={() => singleFileInputRef.current?.click()}
                    className="flex cursor-pointer items-center gap-3 rounded-lg border border-dashed bg-card p-3 text-left transition-colors hover:border-ring hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                  >
                    <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted text-foreground">
                      <Upload aria-hidden="true" className="size-4" />
                    </span>
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-foreground">
                        Pick SKILL.md file
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        Single <code className="font-mono">.md</code> file up to{" "}
                        {formatBytes(MAX_SKILL_CONTENT_BYTES)}
                      </p>
                    </div>
                  </button>

                  <button
                    type="button"
                    disabled={readingFiles}
                    onClick={() => folderInputRef.current?.click()}
                    className="flex cursor-pointer items-center gap-3 rounded-lg border border-dashed bg-card p-3 text-left transition-colors hover:border-ring hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                  >
                    <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted text-foreground">
                      {readingFiles ? (
                        <Loader2
                          aria-hidden="true"
                          className="size-4 animate-spin"
                        />
                      ) : (
                        <FolderUp aria-hidden="true" className="size-4" />
                      )}
                    </span>
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-foreground">
                        Pick skill folder
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        Includes <code className="font-mono">SKILL.md</code> +
                        companion scripts/assets
                      </p>
                    </div>
                  </button>
                </div>

                {uploadWarnings.length > 0 ? (
                  <div
                    role="status"
                    className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs"
                  >
                    <div className="flex items-center gap-2 font-semibold text-warning">
                      <AlertTriangle aria-hidden="true" className="size-3.5" />
                      Upload notices
                    </div>
                    <ul className="mt-1.5 list-disc space-y-1 pl-4 text-foreground/90">
                      {uploadWarnings.map((warning, idx) => (
                        <li key={idx}>{warning}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {uploadContent || uploadExtraFiles.length > 0 || uploadFolderName ? (
                  <div className="space-y-2 rounded-lg border bg-card p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-medium text-foreground">
                        Detected files
                        {uploadFolderName ? (
                          <span className="ml-1.5 font-mono text-[11px] text-muted-foreground">
                            from {uploadFolderName}/
                          </span>
                        ) : null}
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={handleClearUploadedFiles}
                        className="text-muted-foreground hover:text-foreground"
                      >
                        Clear
                      </Button>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      <Badge
                        variant={uploadContent ? "secondary" : "outline"}
                        className={cn(
                          "rounded-lg font-mono text-[11px]",
                          !uploadContent && "border-warning/40 text-warning",
                        )}
                      >
                        <FileText aria-hidden="true" className="size-3" />
                        SKILL.md{" "}
                        {uploadContent
                          ? `(${formatBytes(getUtf8ByteLength(uploadContent))})`
                          : "(missing)"}
                      </Badge>
                      {uploadExtraFiles.map((extra) => (
                        <Badge
                          key={extra.relativePath}
                          variant="outline"
                          className="gap-1 rounded-lg pr-1 font-mono text-[11px]"
                        >
                          <span className="max-w-[220px] truncate">
                            {extra.relativePath}
                          </span>
                          <span className="text-muted-foreground">
                            ({formatBytes(getUtf8ByteLength(extra.content))})
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              handleRemoveExtraFile(extra.relativePath)
                            }
                            aria-label={`Remove ${extra.relativePath}`}
                            className="ml-0.5 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                          >
                            <X aria-hidden="true" className="size-3" />
                          </button>
                        </Badge>
                      ))}
                    </div>
                  </div>
                ) : null}

                <SlugField
                  id="add-skill-slug-upload"
                  slug={slug}
                  slugEdited={slugEdited}
                  onChange={handleSlugInput}
                  onResetAuto={handleResetSlugAuto}
                />

                <div className="space-y-1.5">
                  <Label htmlFor="add-skill-upload-content" className="text-xs">
                    SKILL.md content (editable before saving)
                  </Label>
                  <textarea
                    id="add-skill-upload-content"
                    value={uploadContent}
                    onChange={(e) => handleUploadContentChange(e.target.value)}
                    rows={9}
                    placeholder="Pick a SKILL.md file or folder above, or paste SKILL.md content here…"
                    className={cn(TEXTAREA_CLASS, "min-h-[180px] resize-y")}
                  />
                </div>
              </TabsContent>
            </Tabs>

            {/* Shared Live Audit Bar */}
            <section className="space-y-2 rounded-lg border bg-card p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                  Live Audit
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge
                    variant="secondary"
                    className="rounded-lg font-mono text-[11px] tabular-nums"
                  >
                    ~{estimatedTokens.toLocaleString()} tok
                  </Badge>
                  <Badge
                    variant="outline"
                    className={cn(
                      "rounded-lg font-mono text-[11px] tabular-nums",
                      !withinSizeLimits &&
                        "border-destructive/40 bg-destructive/10 text-destructive",
                    )}
                  >
                    {formatBytes(totalBytes)}
                    {activeExtraFiles.length > 0
                      ? ` · ${activeExtraFiles.length} companion file${
                          activeExtraFiles.length === 1 ? "" : "s"
                        }`
                      : ""}
                  </Badge>
                  {frontmatterIssues.length === 0 ? (
                    <Badge className="rounded-lg border border-success/40 bg-success/10 text-[11px] text-success">
                      <Check aria-hidden="true" className="size-3" />
                      Frontmatter OK
                    </Badge>
                  ) : (
                    <Badge className="rounded-lg border border-warning/40 bg-warning/10 text-[11px] text-warning">
                      <AlertTriangle aria-hidden="true" className="size-3" />
                      {frontmatterIssues.length} lint{" "}
                      {frontmatterIssues.length === 1 ? "issue" : "issues"}
                    </Badge>
                  )}
                </div>
              </div>

              {!withinSizeLimits ? (
                <p className="text-xs text-destructive">
                  Exceeds size/file limit (max{" "}
                  {formatBytes(MAX_SKILL_CONTENT_BYTES)} for SKILL.md,{" "}
                  {formatBytes(MAX_TOTAL_SKILL_BYTES)} total, {MAX_EXTRA_FILES}{" "}
                  companion files).
                </p>
              ) : null}

              {frontmatterIssues.length > 0 ? (
                <div className="rounded-lg border border-warning/40 bg-warning/10 p-2.5">
                  <ul className="list-disc space-y-1 pl-4 text-xs text-foreground/90">
                    {frontmatterIssues.map((issue) => (
                      <li key={issue}>{issue}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </section>

            {/* Target Providers Selector */}
            <section className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                    Target Providers ({selectedProviders.length})
                  </h3>
                  <p className="text-[11px] text-muted-foreground">
                    Choose which local provider directories receive this skill.
                  </p>
                </div>
                {detectedSyncableIds.length > 0 ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    className="rounded-lg"
                    onClick={handleSelectAllDetected}
                  >
                    {allDetectedSelected
                      ? "Deselect all detected"
                      : "Select all detected"}
                  </Button>
                ) : null}
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {syncableProviderOptions.map((provider) => {
                  const checked = selectedProviders.includes(provider.id);
                  return (
                    <label
                      key={provider.id}
                      className={cn(
                        "flex cursor-pointer items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs transition-colors",
                        checked
                          ? "border-ring bg-card"
                          : "bg-card/50 hover:bg-muted/40",
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleProvider(provider.id)}
                          className="size-3.5 rounded border-input accent-primary"
                        />
                        <span
                          aria-hidden="true"
                          className="inline-block size-2 shrink-0 rounded-full"
                          style={{
                            backgroundColor: provider.detected
                              ? providerColors[provider.id]
                              : "var(--muted-foreground)",
                            opacity: provider.detected ? 1 : 0.35,
                          }}
                        />
                        <span className="truncate font-medium text-foreground">
                          {provider.label}
                        </span>
                      </span>
                      {provider.detected ? (
                        <Badge
                          variant="secondary"
                          className="h-4 shrink-0 rounded-lg px-1.5 text-[10px]"
                        >
                          Detected
                        </Badge>
                      ) : (
                        <span className="shrink-0 text-[10px] text-muted-foreground">
                          Not yet created
                        </span>
                      )}
                    </label>
                  );
                })}
              </div>

              {selectedProviders.length === 0 ? (
                <p className="text-[11px] text-destructive">
                  Select at least one target provider.
                </p>
              ) : null}

              <label className="flex cursor-pointer items-start gap-2 rounded-lg border bg-card px-3 py-2.5 text-xs">
                <input
                  type="checkbox"
                  checked={overwrite}
                  onChange={(e) => {
                    setOverwrite(e.target.checked);
                    setSubmitError(null);
                  }}
                  className="mt-0.5 size-3.5 rounded border-input accent-primary"
                />
                <span className="space-y-0.5">
                  <span className="block font-medium text-foreground">
                    Overwrite existing copies if already installed
                  </span>
                  <span className="block text-[11px] text-muted-foreground">
                    Off by default to protect existing local skills from
                    accidental replacement.
                  </span>
                </span>
              </label>
            </section>
          </div>

          <SheetFooter className="flex-row items-center justify-between gap-2 border-t bg-card px-5 py-3">
            <span className="text-[11px] text-muted-foreground">
              Writes only to local skill folders on this machine.
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="rounded-lg text-xs"
                disabled={submitting}
                onClick={() => onOpenChange(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                size="sm"
                className="gap-1.5 rounded-lg text-xs"
                disabled={!canSubmit}
              >
                {submitting ? (
                  <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
                ) : (
                  <Plus aria-hidden="true" className="size-3.5" />
                )}
                {submitting ? "Creating…" : "Create skill"}
              </Button>
            </div>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}
