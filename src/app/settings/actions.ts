"use server";

/**
 * Settings actions that are not preferences.
 */

import { revalidatePath } from "next/cache";
import { BACKUP_SETTING_KEY, createBackup } from "@/domain/backup";
import { setSetting } from "@/domain/profile";
import { db } from "@/server/db";
import { todayIso } from "@/lib/date";

export interface BackupActionState {
  status: "idle" | "done" | "error";
  name?: string;
  error?: string;
}

export async function backUpNowAction(
  _prev: BackupActionState,
  _formData: FormData,
): Promise<BackupActionState> {
  try {
    const result = createBackup();
    // A manual backup counts as today's, so the next launch does not take a
    // second one minutes later.
    setSetting(db(), BACKUP_SETTING_KEY, todayIso());
    revalidatePath("/settings");
    return { status: "done", name: result.created.name };
  } catch (cause) {
    return {
      status: "error",
      error: `Could not write the backup: ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
    };
  }
}
