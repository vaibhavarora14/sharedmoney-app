import React, { useEffect, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Modal, ScrollView, View } from "react-native";
import { Button, Card, Text, useTheme } from "react-native-paper";
import { SafeAreaView } from "react-native-safe-area-context";
import { trackExpenseWrite, listExpenses, type ExpenseDraft } from "../utils/expenseDraft";
import { queryKeys } from "../hooks/queryKeys";
import { useQueryClient } from "@tanstack/react-query";
import { currentExpenseReceipts, syncExpenseReceipts } from "../utils/expenseReceiptActions";
import { commitExpenseReceiptsToCache } from "../utils/transactionOptimisticCache";
import { persistExpense, restoreExpensePhotos, removeExpenseDraft } from "../utils/keptExpense";
import { formatShareCurrency } from "../utils/settleShareMessage";

export function KeptExpenses({
  userId,
  groupId,
  onResume,
}: {
  userId: string;
  groupId?: string;
  onResume: (d: ExpenseDraft) => void;
}) {
  const [rows, setRows] = useState<ExpenseDraft[]>([]);
  const [discard, setDiscard] = useState<ExpenseDraft | null>(null);
  const [error, setError] = useState(false);
  const theme = useTheme();
  const queryClient = useQueryClient();
  const [missing,setMissing]=useState(false);
  const [uploading,setUploading] = useState(false);
  const activeUpload = React.useRef(false);
  const owner = React.useRef(userId);
  React.useLayoutEffect(()=>{
    owner.current=userId;
    return ()=>{owner.current="";};
  },[userId]);
  async function retry(row: ExpenseDraft) {
    if (activeUpload.current || row.userId !== owner.current) return;
    const bill=row.confirmedBill;

    activeUpload.current=true;
    setUploading(true);
    setError(false);
    try {
      // The expense is confirmed. Do not reopen the editor, create a group,
      // or submit another expense even if the one-off switch has changed.
      row=await restoreExpensePhotos(row);
      if (owner.current!==row.userId) return;
      if (!bill || !row.photosOnly) return onResume(row);
      setMissing(!!row.missingPhotos);
      const photos=[...row.receipts];
      const refresh=()=> (async()=>{
        const current=await currentExpenseReceipts({
          ownerId:row.userId,isCurrent:()=>owner.current===row.userId,
          groupId:bill.group_id,transactionId:bill.id,
        });
        await commitExpenseReceiptsToCache(queryClient,bill.group_id,bill.id,current);
      })().catch(()=>{
        if (owner.current===row.userId) {
          void queryClient.invalidateQueries({queryKey:queryKeys.transactionsFeed(bill.group_id)});
        }
      });
      await syncExpenseReceipts({
        ownerId:row.userId,isCurrent:()=>owner.current===row.userId,
        groupId:bill.group_id,transactionId:bill.id,drafts:photos,removedIds:[],
        onUploaded:async(index,receipt)=>{
          photos[index]={kind:"saved",receipt};
          if (owner.current!==row.userId) throw new Error("Receipt upload interrupted.");

          const updated=await trackExpenseWrite(row.userId,persistExpense({...row,receipts:[...photos]}));
          setRows(items=>items.map(item=>item.clientRequestId===row.clientRequestId ? updated : item));
          await refresh();
        },
      });
      if (owner.current!==row.userId) return;
      await refresh();
      if (owner.current!==row.userId) return;
      if (row.unreadPhotos?.length) return;
      await trackExpenseWrite(row.userId,removeExpenseDraft(row));
      setRows(items=>items.filter(item=>item.clientRequestId!==row.clientRequestId));
    } catch {
      setError(true);
    } finally {
      activeUpload.current=false;
      setUploading(false);
    }
  }
  useEffect(() => {
    let active = true;
    void listExpenses(AsyncStorage, userId)
      .then((items) => {
        if (active) setRows(items.filter((d) => !groupId || d.groupId === groupId));
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, [userId, groupId]);
  if (!rows.length && !error && !missing) return null;
  const label = (row: ExpenseDraft) =>
    row.description + ", " + formatShareCurrency(Number(row.amount), row.currency);
  return (
    <SafeAreaView edges={["top"]} style={{ maxHeight: "38%", backgroundColor: theme.colors.background }}>
      <ScrollView contentContainerStyle={{ padding: 12, gap: 8 }}>
        {missing && <Button onPress={()=>setMissing(false)}>Photo unavailable. Retry later or discard the local copy. Dismiss</Button>}
        {error && <Text>Couldn't update the expenses kept on this phone.</Text>}
        {rows
          .filter((row) => row.userId === userId)
          .map((row) => (
            <Card mode="outlined" key={row.clientRequestId}>
              <Card.Title title={row.photosOnly ? "Bill saved · Retry photos" : row.confirmedBill ? "Bill saved · Check changes or photos" : "Not saved yet"} subtitle={label(row)} />
              <Card.Actions>
                <Button disabled={uploading} onPress={() => setDiscard(row)}>Discard</Button>
                <Button disabled={uploading} onPress={() => void retry(row)}>{row.photosOnly ? "Retry photos" : "Try again"}</Button>
              </Card.Actions>
            </Card>
          ))}
      </ScrollView>
      {discard && discard.userId === userId && (
        <Modal transparent onRequestClose={() => setDiscard(null)}>
          <View
            style={{ flex: 1, backgroundColor: theme.colors.backdrop, justifyContent: "center", padding: 24 }}
          >
            <Card>
              <Card.Title title={discard.confirmedBill ? "Discard local changes and photos?" : "Discard this expense?"} />
              <Card.Content>
                <Text>{label(discard)}. This removes the copy on this phone. Any saved bill stays in the group.</Text>
              </Card.Content>
              <Card.Actions>
                <Button onPress={() => setDiscard(null)}>Keep it</Button>
                <Button
                  onPress={async () => {
                    try {
                      await trackExpenseWrite(discard.userId,removeExpenseDraft(discard));
                      setRows((items) => items.filter((row) => row !== discard));
                    } catch {
                      setError(true);
                    }
                    setDiscard(null);
                  }}
                >
                  Discard
                </Button>
              </Card.Actions>
            </Card>
          </View>
        </Modal>
      )}
    </SafeAreaView>
  );
}
