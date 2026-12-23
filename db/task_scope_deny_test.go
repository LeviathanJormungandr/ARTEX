package db

import (
	"errors"
	"fmt"
	"testing"
	"time"
)

// TestDenyTaskScope pins the operator decline of an agent scope request: the
// row is kept and marked denied, a repeat agent request reports the denial
// instead of a new pending row, Turbo never overrides it, an operator approval
// clears it, and a denied row is not declared scope.
func TestDenyTaskScope(t *testing.T) {
	d, assets, _ := testSetup(t)
	t.Cleanup(func() { d.Close() })

	task, err := d.CreateTask("scope deny", "goal", nil, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { cleanupErr(t, "task", d.DeleteTask(task.ID)) })

	stamp := time.Now().UnixNano()
	host := fmt.Sprintf("api.deny%d.invalid", stamp)

	if n, err := assets.DenyTaskScope(task.ID, "subdomain", host); err != nil || n != 0 {
		t.Fatalf("deny of a missing entry: n=%d err=%v, want 0 nil", n, err)
	}

	first, err := assets.AddAgentScope(task.ID, "subdomain", host, "Network access requested: first", "agent")
	if err != nil {
		t.Fatal(err)
	}
	if first.ApprovedByOperator || first.DeniedAt != nil {
		t.Fatalf("new agent request must be pending: %+v", first)
	}
	if ok, err := assets.HostInDeclaredScope(task.ID, host); err != nil || !ok {
		t.Fatalf("a pending agent row is declared scope before denial: ok=%v err=%v", ok, err)
	}

	n, err := assets.DenyTaskScope(task.ID, "subdomain", host)
	if err != nil || n != 1 {
		t.Fatalf("deny: n=%d err=%v, want 1 nil", n, err)
	}
	if _, err := assets.DenyTaskScope(task.ID, "subdomain", host); !errors.Is(err, ErrScopeNotPending) {
		t.Fatalf("second deny: err=%v, want ErrScopeNotPending", err)
	}

	repeat, err := assets.AddAgentScope(task.ID, "subdomain", host, "Network access requested: again", "agent")
	if err != nil {
		t.Fatal(err)
	}
	if repeat.DeniedAt == nil || repeat.ApprovedByOperator {
		t.Fatalf("repeat request must report the denial: %+v", repeat)
	}
	rows, err := assets.ListTaskScope(task.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 || rows[0].DeniedAt == nil || rows[0].CreatedAt.IsZero() {
		t.Fatalf("want one denied row with created_at, got %+v", rows)
	}
	if ok, err := assets.HostInDeclaredScope(task.ID, host); err != nil || ok {
		t.Fatalf("a denied row must not be declared scope: ok=%v err=%v", ok, err)
	}
	if expanded, err := assets.isScopeExpansion(task.ID, TaskScope{TaskID: task.ID, Kind: "subdomain", Domain: host}); err != nil || expanded {
		// With only a denied row the task has no declared scope, so nothing is an expansion.
		t.Fatalf("isScopeExpansion with only a denied row: expanded=%v err=%v", expanded, err)
	}

	// Turbo must not promote the denied row, by bulk promotion or by a repeat request.
	if _, err := d.Exec(`UPDATE tasks SET turbo=true WHERE id=$1`, task.ID); err != nil {
		t.Fatal(err)
	}
	tx, err := d.Begin()
	if err != nil {
		t.Fatal(err)
	}
	if err := promoteTaskScopeForTurboTx(tx, task.ID); err != nil {
		_ = tx.Rollback()
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	turboRepeat, err := assets.AddAgentScope(task.ID, "subdomain", host, "Network access requested: turbo", "agent")
	if err != nil {
		t.Fatal(err)
	}
	if turboRepeat.ApprovedByOperator {
		t.Fatalf("Turbo must not override an operator decline: %+v", turboRepeat)
	}
	if rows, err = assets.ListTaskScope(task.ID); err != nil || len(rows) != 1 || rows[0].ApprovedByOperator || rows[0].DeniedAt == nil {
		t.Fatalf("after Turbo: want one denied, unapproved row, got %+v err=%v", rows, err)
	}
	if _, err := d.Exec(`UPDATE tasks SET turbo=false WHERE id=$1`, task.ID); err != nil {
		t.Fatal(err)
	}

	// Operator approval reverses the decline.
	approved, err := assets.AddOperatorScope(task.ID, "subdomain", host, "")
	if err != nil {
		t.Fatal(err)
	}
	if !approved.ApprovedByOperator {
		t.Fatalf("operator approval: %+v", approved)
	}
	if rows, err = assets.ListTaskScope(task.ID); err != nil || len(rows) != 1 || !rows[0].ApprovedByOperator || rows[0].DeniedAt != nil {
		t.Fatalf("after approval: want one approved, undenied row, got %+v err=%v", rows, err)
	}
	if _, err := assets.DenyTaskScope(task.ID, "subdomain", host); !errors.Is(err, ErrScopeNotPending) {
		t.Fatalf("deny of an approved entry: err=%v, want ErrScopeNotPending", err)
	}
}

// TestDenyTaskScopeSingleHostIP checks that denying a host IP matches the row
// the agent wrote (kind ip, /32), and that approving the bare IP clears it.
func TestDenyTaskScopeSingleHostIP(t *testing.T) {
	d, assets, _ := testSetup(t)
	t.Cleanup(func() { d.Close() })

	task, err := d.CreateTask("scope deny ip", "goal", nil, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { cleanupErr(t, "task", d.DeleteTask(task.ID)) })

	const ip = "198.51.100.77"
	if _, err := assets.AddAgentScope(task.ID, "ip", ip, "Network access requested: ip", "agent"); err != nil {
		t.Fatal(err)
	}
	if n, err := assets.DenyTaskScope(task.ID, "ip", ip+"/32"); err != nil || n != 1 {
		t.Fatalf("deny ip: n=%d err=%v, want 1 nil", n, err)
	}
	if ok, err := assets.HostInDeclaredScope(task.ID, ip); err != nil || ok {
		t.Fatalf("a denied ip row must not be declared scope: ok=%v err=%v", ok, err)
	}
	if _, err := assets.AddOperatorScope(task.ID, "ip", ip, ""); err != nil {
		t.Fatal(err)
	}
	rows, err := assets.ListTaskScope(task.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 || !rows[0].ApprovedByOperator || rows[0].DeniedAt != nil {
		t.Fatalf("after approving the ip: want one approved, undenied row, got %+v", rows)
	}
}
