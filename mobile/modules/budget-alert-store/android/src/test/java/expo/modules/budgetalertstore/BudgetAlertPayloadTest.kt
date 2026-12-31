package expo.modules.budgetalertstore

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class BudgetAlertPayloadTest {
  @Test fun expensePushesAreNotBudgetTraffic() {
    val expense = mapOf(
      "title" to "Dinner",
      "message" to "Added to Trip",
      "body" to """{"schema_version":1,"route":"notification-detail","notification_id":"n1"}""",
    )
    assertEquals(BudgetAlertPayload.Kind.NotBudget, BudgetAlertPayload.classify(expense))
    assertEquals(BudgetAlertPayload.Kind.NotBudget, BudgetAlertPayload.classify(emptyMap()))
    assertEquals(BudgetAlertPayload.Kind.NotBudget, BudgetAlertPayload.classify(mapOf("body" to "")))
    assertEquals(BudgetAlertPayload.Kind.NotBudget, BudgetAlertPayload.classify(mapOf("event_type" to "expense")))
  }

  @Test fun budgetFieldsInsideTheExpoBody() {
    val kind = BudgetAlertPayload.classify(
      mapOf("body" to """{"event_type":"budget_update","nonce":"n","exp":"1","sig":"s"}"""),
    )
    assertTrue(kind is BudgetAlertPayload.Kind.Budget)
    assertEquals("n", (kind as BudgetAlertPayload.Kind.Budget).fields["nonce"])
  }

  @Test fun budgetFieldsAtTheTopLevel() {
    val kind = BudgetAlertPayload.classify(mapOf("event_type" to "budget_update", "nonce" to "n", "exp" to "1", "sig" to "s"))
    assertTrue(kind is BudgetAlertPayload.Kind.Budget)
  }

  @Test fun partlyBudgetShapedMessagesAreBudgetTraffic() {
    assertTrue(BudgetAlertPayload.classify(mapOf("nonce" to "n")) is BudgetAlertPayload.Kind.Budget)
    assertTrue(BudgetAlertPayload.classify(mapOf("body" to """{"sig":"s"}""")) is BudgetAlertPayload.Kind.Budget)
    assertTrue(BudgetAlertPayload.classify(mapOf("body" to """{"exp":"1","event_type":"other"}""")) is BudgetAlertPayload.Kind.Budget)
  }

  @Test fun unparseableBodiesAreDropped() {
    assertEquals(BudgetAlertPayload.Kind.Unparseable, BudgetAlertPayload.classify(mapOf("body" to "not json")))
    assertEquals(BudgetAlertPayload.Kind.Unparseable, BudgetAlertPayload.classify(mapOf("body" to "[1,2]")))
    assertEquals(BudgetAlertPayload.Kind.Unparseable, BudgetAlertPayload.classify(mapOf("body" to "{\"nonce\":")))
  }
}
