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

// AsyncStorage on web uses localStorage. Keep only small references there.
// The object store holds blobs under account, request and photo identifiers.
async function webPhoto(draft: ExpenseDraft, id?: string, blob?: Blob | null): Promise<Blob | undefined> {
  const prefix = JSON.stringify([draft.userId, draft.clientRequestId]) + "/";
  const key = prefix + id;
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("expense-photos", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("photos");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction("photos", blob !== undefined || !id ? "readwrite" : "readonly");
      const store = tx.objectStore("photos");
      tx.onabort = () => {
        db.close();
        reject(tx.error);
      };
      const request = !id
        ? store.delete(IDBKeyRange.bound(prefix, prefix + "\uffff"))
        : blob === null
          ? store.delete(key)
          : blob
            ? store.add(blob, key)
            : store.get(key);
      tx.oncomplete = () => {
        db.close();
        resolve(blob || !id ? undefined : (request.result as Blob));
      };
    };
  });
}

export async function restoreExpensePhotos(draft: ExpenseDraft): Promise<ExpenseDraft> {
  const originals=[...draft.receipts,...(draft.unreadPhotos??[])];
  const receipts = await Promise.allSettled(
    originals.map(async (photo) => {
      if (photo.kind === "saved") return photo;
      if (Platform.OS!=="web") {
        const {fs,root}=await folder(draft);
        const uri=root+encodeURIComponent(photo.id)+".jpg";
        const info=await fs.getInfoAsync(uri);
        if (!info.exists || info.isDirectory || info.size===0) throw new Error("Receipt unavailable.");
        return {...photo,uri};
      }
      if (photo.uri !== "indexeddb:photo") return photo;
      const blob = await webPhoto(draft, photo.id);
      if (!blob) throw new Error("Couldn't find the receipt on this device.");
      const uri = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
      return { ...photo, uri };
    }),
  );
  return { ...draft, unreadPhotos: originals.filter((_,index)=>receipts[index].status==="rejected"), missingPhotos: receipts.some(result=>result.status==="rejected"),
    receipts:receipts.flatMap(result=>result.status==="fulfilled"?[result.value]:[]) };
}

export async function persistExpense(draft: ExpenseDraft) {
  const receipts = [];
  const undo: Array<() => Promise<unknown>> = [];
  try {
    for (const photo of draft.receipts) {
      if (photo.kind === "saved" || photo.uri === "indexeddb:photo") {
        receipts.push(photo);
        continue;
      }
      if (Platform.OS === "web") {
        if (await webPhoto(draft, photo.id)) {
          receipts.push({ ...photo, uri: "indexeddb:photo" });
          continue;
        }
        const response = await fetch(photo.uri);
        if (!response.ok) throw new Error("Could not read the selected photo.");
        await webPhoto(draft, photo.id, await response.blob());
        undo.push(() => webPhoto(draft, photo.id, null));
        receipts.push({ ...photo, uri: "indexeddb:photo" });
      } else {
        const { fs, root } = await folder(draft);
        const uri = root + encodeURIComponent(photo.id) + ".jpg";
        if (!(await fs.getInfoAsync(root)).exists) await fs.makeDirectoryAsync(root, { intermediates: true });
        if (uri !== photo.uri && !(await fs.getInfoAsync(uri)).exists) {
          undo.push(() => fs.deleteAsync(uri, { idempotent: true }));
          await fs.copyAsync({ from: photo.uri, to: uri });
        }
        receipts.push({ ...photo, uri });
      }
    }
    const kept = { ...draft, receipts };
    await keepExpense(AsyncStorage, kept);
    return Platform.OS === "web" ? draft : kept;
  } catch (error) {
    // Reusing a kept draft must never remove its already committed photos.
    await Promise.allSettled(undo.map((remove) => remove()));
    throw error;
  }
}

export async function removeExpenseDraft(draft: ExpenseDraft) {
  await forgetExpense(AsyncStorage, draft);
  await releaseExpensePhotos(draft);
}

export async function releaseExpensePhotos(draft: ExpenseDraft) {
  if (Platform.OS === "web") {
    if (draft.receipts.length || typeof indexedDB !== "undefined") await webPhoto(draft);
  } else {
    const { fs, root } = await folder(draft);
    await fs.deleteAsync(root, { idempotent: true });
  }
}
