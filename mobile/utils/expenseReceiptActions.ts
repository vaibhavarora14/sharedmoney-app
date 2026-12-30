import * as ImageManipulator from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import { supabase } from "../supabase";
import {
  EXPENSE_RECEIPT_BUCKET,
  EXPENSE_RECEIPT_JPEG_QUALITY,
  EXPENSE_RECEIPT_SIGNED_URL_TTL_SEC,
  MAX_EXPENSE_RECEIPT_BYTES,
  newReceiptId,
  receiptObjectPath,
  resizeForReceipt,
  type TransactionReceipt,
} from "./expenseReceipts";

import type { LocalReceiptDraft, ReceiptDraft } from "./expenseReceipts";
export type { LocalReceiptDraft, ReceiptDraft, SavedReceiptDraft } from "./expenseReceipts";

export async function pickExpenseReceipts(source: "camera" | "library"): Promise<LocalReceiptDraft[]> {
  const permission = source === "camera"
    ? await ImagePicker.requestCameraPermissionsAsync()
    : await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!permission.granted) {
    throw new Error(
      source === "camera"
        ? "Camera permission is required to photograph a receipt."
        : "Photo library permission is required to attach a receipt.",
    );
  }

  const options: ImagePicker.ImagePickerOptions = {
    mediaTypes: ["images"],
    quality: 1,
    allowsMultipleSelection: source === "library",
    selectionLimit: 8,
    exif: false,
  };
  const result = source === "camera"
    ? await ImagePicker.launchCameraAsync(options)
    : await ImagePicker.launchImageLibraryAsync(options);
  if (result.canceled) return [];

  const drafts: LocalReceiptDraft[] = [];
  for (const asset of result.assets || []) {
    if (!asset.uri) continue;
    const compressed = await compressReceiptAsset(asset);
    if ((await readUriAsArrayBuffer(compressed.uri)).byteLength > MAX_EXPENSE_RECEIPT_BYTES) {
      throw new Error("That photo is too large. Try another or take a closer crop.");
    }
    drafts.push({
      kind: "local",
      id: newReceiptId(),
      uri: compressed.uri,
      mimeType: compressed.mimeType,
    });
  }
  return drafts;
}

async function compressReceiptAsset(asset: ImagePicker.ImagePickerAsset): Promise<{ uri: string; mimeType: string }> {
  const resize = resizeForReceipt(asset.width, asset.height);
  const actions = resize ? [{ resize }] : [];
  const result = await ImageManipulator.manipulateAsync(
    asset.uri,
    actions,
    { compress: EXPENSE_RECEIPT_JPEG_QUALITY, format: ImageManipulator.SaveFormat.JPEG },
  );
  return { uri: result.uri, mimeType: "image/jpeg" };
}

export async function createReceiptSignedUrl(storagePath: string): Promise<string | null> {
  const { data, error } = await supabase.storage
    .from(EXPENSE_RECEIPT_BUCKET)
    .createSignedUrl(storagePath, EXPENSE_RECEIPT_SIGNED_URL_TTL_SEC);
  if (error) throw error;
  return data?.signedUrl ?? null;
}

type ReceiptOwner = { ownerId: string; isCurrent: () => boolean };
async function verifyOwner(owner: ReceiptOwner) {
  if (!owner.isCurrent()) throw new Error("Receipt upload interrupted.");
  const {data,error}=await supabase.auth.getUser();
  if (error || !owner.ownerId || data.user?.id!==owner.ownerId || !owner.isCurrent()) {
    throw new Error("Sign back in to finish adding your photos.");
  }
}

export async function uploadLocalReceipt(params: ReceiptOwner & {
  groupId: string;
  transactionId: number;
  draft: LocalReceiptDraft;
  sortOrder: number;
}): Promise<TransactionReceipt> {
  const path = receiptObjectPath(params.groupId, params.transactionId, params.draft.id, params.draft.mimeType);
  const body = await readUriAsArrayBuffer(params.draft.uri);
  if (body.byteLength > MAX_EXPENSE_RECEIPT_BYTES) {
    throw new Error("That photo is too large. Try another or take a closer crop.");
  }

  await verifyOwner(params);
  const { error: uploadError } = await supabase.storage
    .from(EXPENSE_RECEIPT_BUCKET)
    .upload(path, body, { contentType: "image/jpeg", upsert: false });
  // Reconcile both lost responses. Never overwrite an existing object or
  // remove a photo whose metadata insert may already have committed.
  const existing = async () => {
    await verifyOwner(params);
    const result = await supabase.from("transaction_receipts")
      .select("id, transaction_id, group_id, storage_path, content_type, byte_size, sort_order, created_at")
      .eq("id", params.draft.id).eq("group_id", params.groupId)
      .eq("transaction_id", params.transactionId).eq("storage_path", path).maybeSingle();
    if (result.error) throw result.error;
    return result.data as TransactionReceipt | null;
  };
  if (uploadError) {
    const receipt = await existing();
    if (receipt) return receipt;
    const url = await createReceiptSignedUrl(path);
    if (!url) throw uploadError;
    const response = await fetch(url);
    if (!response.ok) throw uploadError;
    const uploaded = new Uint8Array(await response.arrayBuffer());
    const bytes = new Uint8Array(body);
    if (uploaded.length !== bytes.length || !uploaded.every((byte,i)=>byte===bytes[i])) throw uploadError;
  }

  await verifyOwner(params);
  const { data, error } = await supabase
    .from("transaction_receipts")
    .insert({
      id: params.draft.id,
      transaction_id: params.transactionId,
      group_id: params.groupId,
      storage_path: path,
      content_type: "image/jpeg",
      byte_size: body.byteLength,
      sort_order: params.sortOrder,
      created_by: params.ownerId,
    })
    .select("id, transaction_id, group_id, storage_path, content_type, byte_size, sort_order, created_at")
    .single();

  if (error || !data) {
    const receipt = await existing();
    if (receipt) return receipt;
    // Only clean up our own newly created object on definitive database
    // rejection. A timeout or unconfirmed read must leave it recoverable.
    const atLimit = error?.code === "P0001" && error.message === "A transaction can have at most 8 receipts";
    if (!uploadError && error && (atLimit || /^(22|23|42501)/.test(error.code))) {
      await verifyOwner(params);
      await supabase.storage.from(EXPENSE_RECEIPT_BUCKET).remove([path]);
    }
    throw error || new Error("Failed to save receipt");
  }
  return data as TransactionReceipt;
}

export async function currentExpenseReceipts(params: ReceiptOwner & {
  groupId:string;transactionId:number;
}): Promise<TransactionReceipt[]> {
  await verifyOwner(params);
  const {data,error}=await supabase.from("transaction_receipts")
    .select("id, transaction_id, group_id, storage_path, content_type, byte_size, sort_order, created_at")
    .eq("transaction_id",params.transactionId).eq("group_id",params.groupId).order("sort_order");
  if (error || !data) throw error ?? new Error("Could not check the saved receipts.");
  await verifyOwner(params);
  return data;
}

export async function syncExpenseReceipts(params: ReceiptOwner & {
  groupId: string;
  transactionId: number;
  drafts: ReceiptDraft[];
  removedIds: string[];
  onUploaded?: (index: number, receipt: TransactionReceipt) => void | Promise<void>;
}): Promise<TransactionReceipt[]> {
  if (params.removedIds.length) {
    for (const receiptId of params.removedIds) {
      await verifyOwner(params);
      await supabase.from("transaction_receipts").delete().eq("id",receiptId)
        .eq("transaction_id",params.transactionId).eq("group_id",params.groupId)
        .then(()=>undefined,()=>undefined);
    }
    // Even a successful DELETE may have matched no rows. The read also
    // reconciles an interrupted response or a partial batch before retry.
    await verifyOwner(params);
    const {data,error}=await supabase.from("transaction_receipts")
      .select("id, transaction_id, group_id, storage_path, content_type, byte_size, sort_order, created_at")
      .eq("transaction_id",params.transactionId).eq("group_id",params.groupId).order("sort_order");
    if (error || !data || data.some(row=>params.removedIds.includes(row.id))) {
      const failure=Object.assign(new Error("Receipt removal not confirmed"),{removal:true,remaining:data});
      throw failure;
    }
    params.removedIds.splice(0);
  }

  const saved: TransactionReceipt[] = [];
  let sortOrder = 0;
  for (const draft of params.drafts) {
    if (draft.kind === "saved") {
      saved.push(draft.receipt);
      sortOrder += 1;
      continue;
    }
    saved.push(await uploadLocalReceipt({
      ownerId:params.ownerId, isCurrent:params.isCurrent,
      groupId: params.groupId,
      transactionId: params.transactionId,
      draft,
      sortOrder,
    }));
    await verifyOwner(params);
    await params.onUploaded?.(sortOrder, saved[sortOrder]);
    sortOrder += 1;
  }
  await verifyOwner(params);
  return saved;
}

async function readUriAsArrayBuffer(uri: string): Promise<ArrayBuffer> {
  const response = await fetch(uri);
  if (!response.ok) {
    throw new Error("Could not read the selected photo.");
  }
  return response.arrayBuffer();
}
