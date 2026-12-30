import { supabase } from "../supabase";
import { onlineManager } from "@tanstack/react-query";
import React, { useRef, useState } from "react";
import { Modal, ScrollView, View, useWindowDimensions } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Button, Chip, List, Text, TextInput, useTheme } from "react-native-paper";
import { fetchParticipants,useUpdateParticipantContact } from "../hooks/useParticipants";
import { useBillSplitPeople } from "../hooks/useBillSplit";
import { useAddMember, useCreateGroup } from "../hooks/useGroupMutations";
import { getUserFriendlyErrorMessage } from "../utils/errorMessages";
import { filterAndSortExistingPeople } from "../utils/peoplePicker";
import {
  duplicatePersonError,
  knownPeopleForPicker,
  newClientRequestId,
  ONEOFF_MAX_OTHERS,
  personFromKnown,
  validateTypedPerson,
  type FastPathPerson,
} from "../utils/splitFastPath";

type Selection = FastPathPerson & { sourceParticipantId?: string };
type Group = { id: string; name: string };
type Pending = {group:Group;ids:Map<string,string>};
type Props = {
  deferRefresh?:(id:string)=>void;
  selectionRef?: React.MutableRefObject<Selection[] | null>;
  pendingRef?:React.MutableRefObject<Pending|null>;
  onExpired?:(people?:Selection[])=>void;
  userId: string;
  groups: Group[];
  others: Selection[];
  multiple: boolean;
  onPeople: (people: Selection[]) => void;
  onGroup: (group: Group, ids?: Map<string, string>) => void;
  onClose: () => void;
};

export function ExpensePeople({ selectionRef, deferRefresh,pendingRef,onExpired,userId, groups, others, multiple, onPeople, onGroup, onClose }: Props) {
  const theme = useTheme();
  const { width, fontScale } = useWindowDimensions();
  const known = useBillSplitPeople({ withAccounts: true,preserveEditor:true });
  const create = useCreateGroup(undefined,true,deferRefresh);
  const add = useAddMember(undefined,true,deferRefresh);
  const updateContact = useUpdateParticipantContact(undefined,true,deferRefresh);
  const [people, setPeople] = useState(others);
  React.useLayoutEffect(() => {
    if (selectionRef) selectionRef.current = people;
  }, [selectionRef, people]);
  const owner = useRef<string | null>(userId);
  React.useLayoutEffect(() => {
    owner.current = userId;
    return () => { owner.current = null; };
  }, [userId]);
  const handledExpiry = useRef(false);
  React.useEffect(() => {
    if (!known.isError || !onExpired || handledExpiry.current || owner.current !== userId) return;
    const failure = known.error as {status?:number;message?:string} | null;
    if (failure?.status !== 401 && !/^(Unauthorized|Not authenticated|JWT expired|JWT has expired)$/i.test(failure?.message ?? "")) return;
    handledExpiry.current = true;
    onExpired(people === others ? undefined : people);
  }, [known.isError, known.error, onExpired, userId, people, others]);
  const [search, setSearch] = useState("");
  const [contact, setContact] = useState(false);
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [error, setError] = useState("");
  const [name, setName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const localPending=useRef<Pending|null>(null);
  const pending=pendingRef??localPending;
  const needsGroup = people.length > 1 && !multiple;
  const directory = knownPeopleForPicker(known.data, userId);
  const matches = filterAndSortExistingPeople(directory, search);
  function remove(key: string) {
    // A group created during an incomplete attempt persists. Never resume
    // adding to that group after the user removed one of its members.
    if (pending.current?.ids.has(key)) pending.current=null;
    setPeople(people.filter((p) => p.key !== key));
    setError("");
  }
  function choose(person: Selection) {
    if (people.some((p) => p.key === person.key)) return remove(person.key);
    if (people.length >= ONEOFF_MAX_OTHERS) return setError("A bill can have up to 20 people besides you.");
    const emailKey=person.email?.trim().toLowerCase();
    if (emailKey && people.some(p=>p.email?.trim().toLowerCase()===emailKey)) {
      return setError("That email is already on this bill.");
    }
    const duplicate = duplicatePersonError(people, person);
    if (duplicate) return setError(duplicate);
    setPeople([...people, person]);
    setSearch("");
    setError("");
    setEmail("");
    setPhone("");
    setContact(false);
  }
  async function createWithPeople() {
    if (busy || name === null) return;
    const emails=people.map(p=>p.email?.trim().toLowerCase()).filter(Boolean);
    if (new Set(emails).size!==emails.length) return setError("That email is already on this bill.");
    if (!name.trim()) return setError("Add a name, like Goa trip or Flat 4B.");
    const checkOnline=()=>{
      if (!onlineManager.isOnline()) throw new Error("Unable to connect to the server. Check your internet connection and try again.");
    };
    const verifyOwner = async () => {
      if (owner.current !== userId) return false;
      const { data, error } = await supabase.auth.getSession();
      if (owner.current !== userId) return false;
      if (error || data.session?.user.id !== userId) {
        throw Object.assign(new Error("Your session has expired. Please sign in again."), {status:401});
      }
      checkOnline();
      return true;
    };
    setBusy(true);
    setError("");
    try {
      checkOnline();
      if (!await verifyOwner()) return;
      // Reuse the group and successful adds after a partial failure.
      if (pending.current && [...pending.current.ids.keys()].some(key=>!people.some(p=>p.key===key))) {
        pending.current=null;
      }
      if (pending.current) {
        const {group,ids}=pending.current;
        const roster=await fetchParticipants(group.id,true);
        if (!await verifyOwner()) return;
        const active=roster.filter(p=>p.user_id!==userId && p.type!=="former");
        // An add may have committed despite a lost response. Do not guess
        // identity from a display name or reuse a group with extra members.
        const expected=new Set(ids.values());
        if (!roster.some(p=>p.user_id===userId && p.type!=="former") ||
            expected.size!==active.length || active.some(p=>!expected.has(p.id))) {
          pending.current=null;
          return setError("The group changed. Check its members before choosing it, or create another group.");
        }
      }
      if (!pending.current) {
        const group = await create.mutate({ name: name.trim() });
        if (owner.current !== userId) return;
        if (!group?.id) throw new Error("Could not create group");
        pending.current = { group, ids: new Map() };
      }
      const { group, ids } = pending.current;
      for (const p of people) {
        if (!await verifyOwner()) return;
        if (ids.has(p.key)) {
          if (p.source === "typed" && p.phone)
            await updateContact.mutate({ groupId: group.id, participantId: ids.get(p.key)!, phone: p.phone });
          continue;
        }
        const sourceParticipantId =
          p.sourceParticipantId ?? directory.find((entry) => personFromKnown(entry).key === p.key)?.id;
        if (p.userId && !sourceParticipantId) throw new Error("Couldn't load the people you know.");
        // Never use the phone invitation endpoint when adding a name.
        const member = await add.mutate({
          groupId: group.id,
          fullName: p.name,
          email: p.email,
          sourceParticipantId,
        });
        if (!member?.id) throw new Error("Could not add everyone to this group");
        if ([...ids.values()].includes(member.id)) {
          setError("Two names refer to the same member. Check who shared this bill.");
          return;
        }
        ids.set(p.key, member.id);
        if (!await verifyOwner()) return;
        if (p.source === "typed" && p.phone)
          await updateContact.mutate({ groupId: group.id, participantId: member.id, phone: p.phone });
      }
      if (await verifyOwner()) onGroup(group, ids);
    } catch (e) {
      if (owner.current !== userId) return;
      if (onExpired && ((e as {status?:number})?.status===401 || /session has expired/i.test(getUserFriendlyErrorMessage(e)))) {
        onExpired(people);
        return;
      }
      setError(getUserFriendlyErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  const back = () => {
    if (busy) return;
    if (name !== null) {
      setName(null);
      setError("");
    } else onClose();
  };
  return (
    <Modal visible onRequestClose={back} presentationStyle="fullScreen">
      <SafeAreaView style={{ flex: 1, backgroundColor: theme.colors.background }}>
        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ padding: 20, gap: 12, maxWidth: 600, width: "100%", alignSelf: "center" }}
        >
          <Text variant="headlineSmall">{name !== null ? "Name the group" : "Who's in?"}</Text>
          {name !== null ? (
            <>
              <TextInput
                label="Group name"
                value={name}
                onChangeText={setName}
                disabled={busy || !!pending.current}
              />
              {error ? <Text style={{ color: theme.colors.error }}>{error}</Text> : null}
              <Button mode="contained" loading={busy} disabled={busy} onPress={createWithPeople}>
                Create group
              </Button>
              <Button disabled={busy} onPress={back}>
                Not now
              </Button>
            </>
          ) : (
            <>
              <TextInput
                label={fontScale > 2.5 ? "Search" : width <= 320 ? "Name or search" : "Type a name or search"}
                value={search}
                onChangeText={(v) => {
                  setSearch(v);
                  setEmail("");setPhone("");setContact(false);
                  setError("");
                }}
              />
              {!directory.length && !groups.length && (
                <Text>
                  Add the people who shared it. Adding a name sends nothing, and they don't need the app.
                </Text>
              )}
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {people.map((p) => (
                  <Chip key={p.key} onClose={() => remove(p.key)}>
                    {p.name}
                  </Chip>
                ))}
              </View>
              {error ? <Text style={{ color: theme.colors.error }}>{error}</Text> : null}
              {needsGroup ? (
                <>
                  <Text>To split with two or more people, put them in a group.</Text>
                  <Button
                    mode="contained"
                    onPress={() => {
                      setError("");
                      setName(pending.current?.group.name ?? people.map((p) => p.name).join(", "));
                    }}
                  >
                    Create group
                  </Button>
                </>
              ) : (
                <Button mode="contained" disabled={!people.length} onPress={() => onPeople(people)}>
                  Done
                </Button>
              )}
              <Button onPress={back}>Cancel</Button>
              {!!search.trim() && (
                <>
                  <Button onPress={() => {setEmail("");setPhone("");setContact(!contact);}}>Add email or phone</Button>
                  {contact && (
                    <>
                      <TextInput label="Email" autoCapitalize="none" value={email} onChangeText={setEmail} />
                      <TextInput
                        label="Phone"
                        keyboardType="phone-pad"
                        value={phone}
                        onChangeText={setPhone}
                      />
                    </>
                  )}
                  <Button
                    onPress={() => {
                      const result = validateTypedPerson({ name: search, email:contact?email:"", phone:contact?phone:"" });
                      if (!result.ok) return setError(result.error);
                      choose({ ...result.person, source: "typed", key: "t:" + newClientRequestId() });
                    }}
                  >
                    Add {search.trim()}
                  </Button>
                </>
              )}
              {groups
                .filter((g) => g.name.toLowerCase().includes(search.trim().toLowerCase()))
                .map((g) => (
                  <List.Item key={g.id} title={g.name} description="Group" onPress={() => onGroup(g)} />
                ))}
              {known.isLoading &&
                [1, 2, 3].map((n) => (
                  <View
                    key={n}
                    style={{ height: 44, backgroundColor: theme.colors.surfaceVariant, borderRadius: 10 }}
                  />
                ))}
              {known.isError && (
                <>
                  <Text>Couldn't load the people you know.</Text>
                  <Button onPress={() => void known.refetch()}>Try again</Button>
                </>
              )}
              {matches.map((entry) => {
                const p = personFromKnown(entry);
                return (
                  <List.Item
                    key={entry.id}
                    title={p.name}
                    description={p.userId ? "Has the app" : "Name only"}
                    onPress={() => choose({ ...p, sourceParticipantId: entry.id })}
                    right={(props) =>
                      people.some((row) => row.key === p.key) ? <List.Icon {...props} icon="check" /> : null
                    }
                  />
                );
              })}
            </>
          )}
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}
