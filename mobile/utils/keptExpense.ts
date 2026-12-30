import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";
import { forgetExpense, keepExpense, type ExpenseDraft } from "./expenseDraft";

async function folder(draft: ExpenseDraft) {
  if (!/^[a-z0-9-]+$/i.test(draft.clientRequestId) || !/^[a-z0-9-]+$/i.test(draft.userId)) {
    throw new Error("Invalid expense identifier");
  }
  const fs = await import("expo-file-system/legacy");
  if (!fs.documentDirectory) throw new Error("Cannot keep photos on this device");
  return { fs, root: fs.documentDirectory + "expense-" + draft.userId + "-" + draft.clientRequestId + "/" };
}

export async function persistExpense(draft: ExpenseDraft) {
  const receipts = [];
  for (const photo of draft.receipts) {
    if (photo.kind === "saved" || photo.uri.startsWith("data:")) {
      receipts.push(photo);
      continue;
    }
    if (Platform.OS === "web") {
      const blob = await (await fetch(photo.uri)).blob();
      const uri = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
      receipts.push({ ...photo, uri });
    } else {
      const { fs, root } = await folder(draft);
      const uri = root + encodeURIComponent(photo.id) + ".jpg";
      if (!(await fs.getInfoAsync(root)).exists) await fs.makeDirectoryAsync(root, { intermediates: true });
      if (uri !== photo.uri && !(await fs.getInfoAsync(uri)).exists) {
        await fs.copyAsync({ from: photo.uri, to: uri });
      }
      receipts.push({ ...photo, uri });
    }
  }
  const kept = { ...draft, receipts };
  await keepExpense(AsyncStorage, kept);
  return kept;
}

export async function removeExpenseDraft(draft: ExpenseDraft) {
  await forgetExpense(AsyncStorage, draft);
  await releaseExpensePhotos(draft);
}

export async function releaseExpensePhotos(draft: ExpenseDraft) {
  if (Platform.OS !== "web") {
    const { fs, root } = await folder(draft);
    await fs.deleteAsync(root, { idempotent: true });
  }
}
