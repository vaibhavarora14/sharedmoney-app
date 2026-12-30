import React, { useEffect, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Modal, ScrollView, View } from "react-native";
import { Button, Card, Text, useTheme } from "react-native-paper";
import { SafeAreaView } from "react-native-safe-area-context";
import { listExpenses, type ExpenseDraft } from "../utils/expenseDraft";
import { removeExpenseDraft } from "../utils/keptExpense";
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
  if (!rows.length && !error) return null;
  const label = (row: ExpenseDraft) =>
    row.description + ", " + formatShareCurrency(Number(row.amount), row.currency);
  return (
    <SafeAreaView edges={["top"]} style={{ maxHeight: "38%", backgroundColor: theme.colors.background }}>
      <ScrollView contentContainerStyle={{ padding: 12, gap: 8 }}>
        {error && <Text>Couldn't update the expenses kept on this phone.</Text>}
        {rows
          .filter((row) => row.userId === userId)
          .map((row) => (
            <Card mode="outlined" key={row.clientRequestId}>
              <Card.Title title={row.confirmedBill ? "Bill saved · Check changes or photos" : "Not saved yet"} subtitle={label(row)} />
              <Card.Actions>
                <Button onPress={() => setDiscard(row)}>Discard</Button>
                <Button onPress={() => onResume(row)}>Try again</Button>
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
                      await removeExpenseDraft(discard);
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
