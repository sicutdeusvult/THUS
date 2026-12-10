import ThusFastVm
import Svm.Spec.Runtime.Executor

/-! Paged implementations of the host calls made by the two Stake fixtures,
each proved equal to the pinned reference implementation.

The reference host calls read and write VM regions through
`ByteArray.extract` and `ByteArray.copySlice`, which the kernel cannot
reduce on a 262144-byte region. Each fast call below is the same monadic
program over the paged state, and `SimAt` is a simulation of the complete
reference result: status, every VM field, and an unchanged host context.

Only `sol_memcpy_`, `sol_memset_`, `sol_log_`, `sol_get_clock_sysvar` and
`sol_get_epoch_rewards_sysvar` are covered. Any other host call makes
`fastHost` return `none`, which fails the enclosing slice check: an
unsupported call is never skipped or approximated. No axiom is added. -/
namespace ThusFast
open Svm

abbrev FSysM := ExceptT (Halt SyscallErr) (StateM FVm)

/-- What stays fixed across a host call handled here. -/
structure HostEnv where
  img : PBuf
  ctx : InvokeCtx
  cfg : MemCfg

/-- The reference host state denoted by a fast VM state. -/
def HostEnv.st (e : HostEnv) (s : FVm) : SysState :=
  { vm := s.toRef e.img, ctx := e.ctx, memCfg := e.cfg }

def runRef {α : Type} (x : SysM α) (s : SysState) : Except (Halt SyscallErr) α × SysState :=
  x.run.run s

def runFast {α : Type} (x : FSysM α) (s : FVm) : Except (Halt SyscallErr) α × FVm :=
  x.run.run s

theorem runRef_bind {α β : Type} (x : SysM α) (f : α → SysM β) (s : SysState) :
    runRef (x >>= f) s =
      match runRef x s with
      | (.ok a, s') => runRef (f a) s'
      | (.error e, s') => (.error e, s') := by
  show (ExceptT.bind x f).run.run s = _
  unfold runRef
  simp only [ExceptT.bind, ExceptT.run, ExceptT.mk, StateT.run, bind, StateT.bind,
    ExceptT.bindCont]
  cases h : x s with
  | mk r s' => cases r <;> rfl

theorem runFast_bind {α β : Type} (x : FSysM α) (f : α → FSysM β) (s : FVm) :
    runFast (x >>= f) s =
      match runFast x s with
      | (.ok a, s') => runFast (f a) s'
      | (.error e, s') => (.error e, s') := by
  show (ExceptT.bind x f).run.run s = _
  unfold runFast
  simp only [ExceptT.bind, ExceptT.run, ExceptT.mk, StateT.run, bind, StateT.bind,
    ExceptT.bindCont]
  cases h : x s with
  | mk r s' => cases r <;> rfl

/-- The fast computation, started in `s`, produces the reference result:
the same value or failure, and a state denoting the reference state. -/
def SimAt (e : HostEnv) (s : FVm) {α : Type} (ref : SysM α) (fast : FSysM α) : Prop :=
  runRef ref (e.st s) = ((runFast fast s).1, e.st (runFast fast s).2)

namespace SimAt
variable {e : HostEnv} {s : FVm} {α β : Type}

theorem bind {x : SysM α} {fx : FSysM α} {f : α → SysM β} {ff : α → FSysM β}
    (h1 : SimAt e s x fx) (h2 : ∀ a s', SimAt e s' (f a) (ff a)) :
    SimAt e s (x >>= f) (fx >>= ff) := by
  unfold SimAt at h1 ⊢
  rw [runRef_bind, runFast_bind, h1]
  cases hr : runFast fx s with
  | mk r s' =>
    cases r with
    | error err => rfl
    | ok a => exact h2 a s'

theorem pure (a : α) : SimAt e s (Pure.pure a) (Pure.pure a) := rfl

theorem throw (err : Halt SyscallErr) : SimAt e s (throw err : SysM α) (MonadExcept.throw err) :=
  rfl

theorem ite (c : Prop) [Decidable c] {a b : SysM α} {fa fb : FSysM α}
    (h1 : SimAt e s a fa) (h2 : SimAt e s b fb) :
    SimAt e s (if c then a else b) (if c then fa else fb) := by
  by_cases h : c
  · rw [ite_eq_left h, ite_eq_left h]; exact h1
  · rw [ite_eq_right h, ite_eq_right h]; exact h2

theorem throw_bind (err : Halt SyscallErr) {k : α → SysM β} {fk : α → FSysM β} :
    SimAt e s (MonadExcept.throw err >>= k) (MonadExcept.throw err >>= fk) := by
  unfold SimAt
  rw [runRef_bind, runFast_bind]
  rfl

/-- `if c then fail` followed by the rest of a `do` block. -/
theorem guard (c : Prop) [Decidable c] (err : Halt SyscallErr) {k : PUnit → SysM β}
    {fk : PUnit → FSysM β} (h : SimAt e s (k ⟨⟩) (fk ⟨⟩)) :
    SimAt e s (if c then (MonadExcept.throw err >>= k) else k ⟨⟩)
      (if c then (MonadExcept.throw err >>= fk) else fk ⟨⟩) :=
  ite c (throw_bind err) h

theorem map (f : α → β) {x : SysM α} {fx : FSysM α} (h : SimAt e s x fx) :
    SimAt e s (f <$> x) (f <$> fx) := by
  rw [map_eq_pure_bind, map_eq_pure_bind]
  exact bind h (fun a _ => pure (f a))

theorem get {f : SysState → SysM β} {ff : FVm → FSysM β}
    (h : SimAt e s (f (e.st s)) (ff s)) :
    SimAt e s (MonadState.get >>= f) (MonadState.get >>= ff) := by
  unfold SimAt at h ⊢
  rw [runRef_bind, runFast_bind]
  exact h

theorem set (st' : SysState) (s' : FVm) (heq : st' = e.st s') :
    SimAt e s (MonadState.set st') (MonadState.set s') := by
  subst heq
  rfl

theorem modify (g : SysState → SysState) (gf : FVm → FVm) (heq : g (e.st s) = e.st (gf s)) :
    SimAt e s (_root_.modify g) (_root_.modify gf) := by
  unfold SimAt
  show ((Except.ok () : Except (Halt SyscallErr) Unit), g (e.st s)) = (Except.ok (), e.st (gf s))
  rw [heq]

end SimAt

/-! ### Primitives -/

def withCu (s : FVm) (cu : Nat) : FVm := { s with cu := cu }

def fcharge (cost : Nat) : FSysM Unit := do
  let s ← get
  if cost > s.cu then
    set (withCu s 0)
    throw (.failed (.instr .computationalBudgetExceeded))
  else set (withCu s (s.cu - cost))

theorem sim_charge (e : HostEnv) (s : FVm) (cost : Nat) :
    SimAt e s (Sys.charge cost) (fcharge cost) := by
  unfold Sys.charge fcharge
  apply SimAt.get
  apply SimAt.ite
  · exact SimAt.bind (SimAt.set _ _ rfl) (fun _ _ => SimAt.throw _)
  · exact SimAt.set _ _ rfl

def fchargeMemOp (sz : Nat) : FSysM Unit :=
  fcharge (max Sys.memOpBaseCost (sz / Sys.cpiBytesPerUnit))

theorem sim_chargeMemOp (e : HostEnv) (s : FVm) (sz : Nat) :
    SimAt e s (Sys.chargeMemOp sz) (fchargeMemOp sz) := sim_charge e s _

def fsetR0 (x : Nat) : FSysM Unit :=
  modify fun s => { s with reg := s.reg.set 0 (UInt64.ofNat x) }

theorem sim_setR0 (e : HostEnv) (s : FVm) (x : Nat) : SimAt e s (Sys.setR0 x) (fsetR0 x) :=
  SimAt.modify _ _ rfl

def fgetCtx (e : HostEnv) : FSysM InvokeCtx := pure e.ctx

theorem sim_getCtx (e : HostEnv) (s : FVm) : SimAt e s Sys.getCtx (fgetCtx e) := rfl

def fcheckAlign (e : HostEnv) : FSysM Bool := pure (!e.ctx.isDeprecated)

theorem sim_checkAlign (e : HostEnv) (s : FVm) : SimAt e s Sys.checkAlign (fcheckAlign e) := rfl

def fgetMem : FSysM FMem := do return (← get).mem

theorem SimAt.getMem {e : HostEnv} {s : FVm} {β : Type} {f : Memory → SysM β}
    {ff : FMem → FSysM β} (h : SimAt e s (f (s.mem.toMemory e.img)) (ff s.mem)) :
    SimAt e s (Sys.getMem >>= f) (fgetMem >>= ff) := by
  unfold SimAt at h ⊢
  rw [runRef_bind, runFast_bind]
  exact h

def fsetMem (m : FMem) : FSysM Unit := modify fun s => { s with mem := m }

theorem sim_setMem (e : HostEnv) (s : FVm) (m : Memory) (fm : FMem)
    (h : m = fm.toMemory e.img) : SimAt e s (Sys.setMem m) (fsetMem fm) := by
  subst h
  exact SimAt.modify _ _ rfl

def ffinishTranslate (e : HostEnv) (l? : Option Loc) (vaddr sz align : Nat) (store : Bool) :
    FSysM Loc := do
  let some l := l? | throw (.failed (.accessViolation vaddr sz store))
  if l.region = .unmapped ∧ l.off = 0 then throw (.failed (.accessViolation vaddr sz store))
  if (← fcheckAlign e) ∧ (← fgetMem).hostAddr l % align ≠ 0 then throw (.failed .syscall)
  return l

theorem sim_finishTranslate (e : HostEnv) (s : FVm) (l? : Option Loc)
    (vaddr sz align : Nat) (store : Bool) :
    SimAt e s (Sys.finishTranslate l? vaddr sz align store)
      (ffinishTranslate e l? vaddr sz align store) := by
  cases l? with
  | none => exact SimAt.throw _
  | some l =>
    unfold Sys.finishTranslate ffinishTranslate
    apply SimAt.guard
    apply SimAt.bind (sim_checkAlign e s)
    intro a s'
    apply SimAt.getMem
    rw [← FMem.hostAddr_refines]
    apply SimAt.guard
    exact SimAt.pure l

def fld (e : HostEnv) (vaddr align sz : Nat) : FSysM Loc := do
  if sz > Sys.longMax then throw (.failed .syscall)
  let s ← get
  ffinishTranslate e (s.mem.translate e.img e.cfg (UInt64.ofNat vaddr) sz false) vaddr sz align false

theorem sim_ld (e : HostEnv) (s : FVm) (vaddr align sz : Nat) :
    SimAt e s (Sys.ld vaddr align sz) (fld e vaddr align sz) := by
  unfold Sys.ld fld
  apply SimAt.guard
  apply SimAt.get
  show SimAt e s (Sys.finishTranslate
    ((s.mem.toMemory e.img).translate e.cfg (UInt64.ofNat vaddr) sz false) vaddr sz align false) _
  rw [← FMem.translate_refines]
  exact sim_finishTranslate e s _ vaddr sz align false

def ftouchSt (e : HostEnv) (vaddr sz : Nat) : FSysM Unit := do
  let s ← get
  let mem := s.mem.grow e.img e.cfg (UInt64.ofNat vaddr) sz
  fsetMem mem
  match mem.translate e.img e.cfg (UInt64.ofNat vaddr) sz true with
  | some l =>
    if l.region = .unmapped ∧ l.off = 0 then throw (.failed (.accessViolation vaddr sz true))
  | none => throw (.failed (.accessViolation vaddr sz true))

theorem sim_touchSt (e : HostEnv) (s : FVm) (vaddr sz : Nat) :
    SimAt e s (Sys.touchSt vaddr sz) (ftouchSt e vaddr sz) := by
  unfold Sys.touchSt ftouchSt
  apply SimAt.get
  show SimAt e s
    (Sys.setMem ((s.mem.toMemory e.img).growForWrite e.cfg (UInt64.ofNat vaddr) sz) >>= fun _ =>
      match ((s.mem.toMemory e.img).growForWrite e.cfg (UInt64.ofNat vaddr) sz).translate e.cfg
          (UInt64.ofNat vaddr) sz true with
      | some l =>
        if l.region = .unmapped ∧ l.off = 0 then
          Sys.fail (.accessViolation vaddr sz true) else Pure.pure ()
      | none => Sys.fail (.accessViolation vaddr sz true)) _
  rw [← FMem.grow_refines, ← FMem.translate_refines]
  apply SimAt.bind (sim_setMem e s _ _ rfl)
  intro _ s'
  cases (s.mem.grow e.img e.cfg (UInt64.ofNat vaddr) sz).translate e.img e.cfg
      (UInt64.ofNat vaddr) sz true with
  | none => exact SimAt.throw _
  | some l => exact SimAt.ite _ (SimAt.throw _) (SimAt.pure _)

def fst (e : HostEnv) (vaddr align sz : Nat) : FSysM Loc := do
  if sz > Sys.longMax then throw (.failed .syscall)
  let s ← get
  let mem := s.mem.grow e.img e.cfg (UInt64.ofNat vaddr) sz
  fsetMem mem
  ffinishTranslate e (mem.translate e.img e.cfg (UInt64.ofNat vaddr) sz true) vaddr sz align true

theorem sim_st (e : HostEnv) (s : FVm) (vaddr align sz : Nat) :
    SimAt e s (Sys.st vaddr align sz) (fst e vaddr align sz) := by
  unfold Sys.st fst
  apply SimAt.guard
  apply SimAt.get
  show SimAt e s
    (Sys.setMem ((s.mem.toMemory e.img).growForWrite e.cfg (UInt64.ofNat vaddr) sz) >>= fun _ =>
      Sys.finishTranslate
        (((s.mem.toMemory e.img).growForWrite e.cfg (UInt64.ofNat vaddr) sz).translate e.cfg
          (UInt64.ofNat vaddr) sz true) vaddr sz align true) _
  rw [← FMem.grow_refines, ← FMem.translate_refines]
  apply SimAt.bind (sim_setMem e s _ _ rfl)
  intro _ s'
  exact sim_finishTranslate e s' _ vaddr sz align true

def fsliceLd (e : HostEnv) (vaddr align sz : Nat) : FSysM (Option Loc) := do
  if sz > Sys.longMax then throw (.failed .syscall)
  if sz = 0 then return none
  return some (← fld e vaddr align sz)

theorem sim_sliceLd (e : HostEnv) (s : FVm) (vaddr align sz : Nat) :
    SimAt e s (Sys.sliceLd vaddr align sz) (fsliceLd e vaddr align sz) := by
  unfold Sys.sliceLd fsliceLd
  apply SimAt.guard
  apply SimAt.ite
  · exact SimAt.pure none
  · exact SimAt.bind (sim_ld e s vaddr align sz) (fun a _ => SimAt.pure (some a))

def fsliceSt (e : HostEnv) (vaddr align sz : Nat) : FSysM (Option Loc) := do
  if sz > Sys.longMax then throw (.failed .syscall)
  if sz = 0 then return none
  return some (← fst e vaddr align sz)

theorem sim_sliceSt (e : HostEnv) (s : FVm) (vaddr align sz : Nat) :
    SimAt e s (Sys.sliceSt vaddr align sz) (fsliceSt e vaddr align sz) := by
  unfold Sys.sliceSt fsliceSt
  apply SimAt.guard
  apply SimAt.ite
  · exact SimAt.pure none
  · exact SimAt.bind (sim_st e s vaddr align sz) (fun a _ => SimAt.pure (some a))

def freadBytes (e : HostEnv) (l : Loc) (n : Nat) : FSysM ByteArray := do
  return (← fgetMem).readBytes e.img l n

theorem sim_readBytes (e : HostEnv) (s : FVm) (l : Loc) (n : Nat) :
    SimAt e s (Sys.readBytes l n) (freadBytes e l n) := by
  unfold Sys.readBytes freadBytes
  apply SimAt.getMem
  rw [← FMem.readBytes_refines]
  exact SimAt.pure _

def freadSlice (e : HostEnv) (l : Option Loc) (n : Nat) : FSysM ByteArray :=
  match l with
  | some l => freadBytes e l n
  | none => pure ByteArray.empty

theorem sim_readSlice (e : HostEnv) (s : FVm) (l : Option Loc) (n : Nat) :
    SimAt e s (Sys.readSlice l n) (freadSlice e l n) := by
  cases l with
  | none => exact SimAt.pure _
  | some l => exact sim_readBytes e s l n

def fwriteBytes (l : Loc) (b : ByteArray) : FSysM Unit := do
  let m ← fgetMem
  fsetMem (m.writeBytes l b)

theorem sim_writeBytes (e : HostEnv) (s : FVm) (l : Loc) (b : ByteArray) :
    SimAt e s (Sys.writeBytes l b) (fwriteBytes l b) := by
  unfold Sys.writeBytes fwriteBytes
  apply SimAt.getMem
  exact sim_setMem e s _ _ (FMem.writeBytes_refines e.img s.mem l b).symm

def fwriteSlice (l : Option Loc) (b : ByteArray) : FSysM Unit :=
  match l with
  | some l => fwriteBytes l b
  | none => pure ()

theorem sim_writeSlice (e : HostEnv) (s : FVm) (l : Option Loc) (b : ByteArray) :
    SimAt e s (Sys.writeSlice l b) (fwriteSlice l b) := by
  cases l with
  | none => exact SimAt.pure _
  | some l => exact sim_writeBytes e s l b

/-! ### Mutable translation of a single range

Every host call handled here translates exactly one mutable range. For a
one-element query list the reference `translateMut` loops reduce to a touch
followed by one translation; the overlap check has no pair to compare. -/

def translateMut1 (q : Sys.Query) : SysM (List (Option Loc)) := do
  if !(q.isSlice && q.sz == 0) then Sys.touchSt q.vaddr q.sz
  let l ← if q.isSlice then Sys.sliceSt q.vaddr q.align q.sz
    else some <$> Sys.st q.vaddr q.align q.sz
  pure [l]

theorem translateMut_single (q : Sys.Query) : Sys.translateMut [q] = translateMut1 q := by
  simp only [Sys.translateMut, translateMut1]
  by_cases h2 : q.isSlice = true <;> by_cases h3 : q.sz = 0 <;> simp [h2, h3]

def ftranslateMut1 (e : HostEnv) (q : Sys.Query) : FSysM (List (Option Loc)) := do
  if !(q.isSlice && q.sz == 0) then ftouchSt e q.vaddr q.sz
  let l ← if q.isSlice then fsliceSt e q.vaddr q.align q.sz
    else some <$> fst e q.vaddr q.align q.sz
  pure [l]

theorem sim_translateMut1 (e : HostEnv) (s : FVm) (q : Sys.Query) :
    SimAt e s (Sys.translateMut [q]) (ftranslateMut1 e q) := by
  rw [translateMut_single]
  unfold translateMut1 ftranslateMut1
  have rest : ∀ s' : FVm, SimAt e s'
      (if q.isSlice = true then Sys.sliceSt q.vaddr q.align q.sz >>= fun l => Pure.pure [l]
        else (some <$> Sys.st q.vaddr q.align q.sz) >>= fun l => Pure.pure [l])
      (if q.isSlice = true then fsliceSt e q.vaddr q.align q.sz >>= fun l => Pure.pure [l]
        else (some <$> fst e q.vaddr q.align q.sz) >>= fun l => Pure.pure [l]) := by
    intro s'
    apply SimAt.ite
    · exact SimAt.bind (sim_sliceSt e s' _ _ _) (fun l _ => SimAt.pure _)
    · exact SimAt.bind (SimAt.map _ (sim_st e s' _ _ _)) (fun l _ => SimAt.pure _)
  exact SimAt.ite _ (SimAt.bind (sim_touchSt e s _ _) (fun _ s' => rest s')) (rest s)

/-! ### The five host calls -/

abbrev FSyscall := Nat → Nat → Nat → Nat → Nat → FSysM Unit

def fmemmoveCore (e : HostEnv) (dst src sz : Nat) : FSysM Unit := do
  if sz = 0 then return
  let [d] ← ftranslateMut1 e { vaddr := dst, align := 1, sz, isSlice := true }
    | throw (.failed .syscall)
  let s ← fld e src 1 sz
  fwriteSlice d (← freadBytes e s sz)

theorem sim_memmoveCore (e : HostEnv) (s : FVm) (dst src sz : Nat) :
    SimAt e s (Sys.memmoveCore dst src sz) (fmemmoveCore e dst src sz) := by
  unfold Sys.memmoveCore fmemmoveCore
  apply SimAt.ite
  · exact SimAt.pure _
  · apply SimAt.bind (sim_translateMut1 e s _)
    intro ls s1
    match ls with
    | [] => exact SimAt.throw _
    | [d] =>
      apply SimAt.bind (sim_ld e s1 src 1 sz)
      intro l s2
      apply SimAt.bind (sim_readBytes e s2 l sz)
      intro b s3
      exact sim_writeSlice e s3 d b
    | _ :: _ :: _ => exact SimAt.throw _

def fmemcpy (e : HostEnv) : FSyscall := fun dst src sz _ _ => do
  fchargeMemOp sz
  fsetR0 0
  if Sys.overlaps src sz dst sz then throw (.failed .syscall)
  fmemmoveCore e dst src sz

theorem sim_memcpy (e : HostEnv) (s : FVm) (a b c d f : Nat) :
    SimAt e s (Sys.memcpy a b c d f) (fmemcpy e a b c d f) := by
  unfold Sys.memcpy fmemcpy
  apply SimAt.bind (sim_chargeMemOp e s c)
  intro _ s1
  apply SimAt.bind (sim_setR0 e s1 0)
  intro _ s2
  apply SimAt.guard
  exact sim_memmoveCore e s2 a b c

def fmemset (e : HostEnv) : FSyscall := fun dst c sz _ _ => do
  fsetR0 0
  fchargeMemOp sz
  if sz = 0 then return
  let [d] ← ftranslateMut1 e { vaddr := dst, align := 1, sz, isSlice := true }
    | throw (.failed .syscall)
  fwriteSlice d (ByteArray.mk (Array.replicate sz (UInt8.ofNat (c % 256))))

theorem sim_memset (e : HostEnv) (s : FVm) (a b c d f : Nat) :
    SimAt e s (Sys.memset a b c d f) (fmemset e a b c d f) := by
  unfold Sys.memset fmemset
  apply SimAt.bind (sim_setR0 e s 0)
  intro _ s1
  apply SimAt.bind (sim_chargeMemOp e s1 c)
  intro _ s2
  apply SimAt.ite
  · exact SimAt.pure _
  · apply SimAt.bind (sim_translateMut1 e s2 _)
    intro ls s3
    match ls with
    | [] => exact SimAt.throw _
    | [l] => exact sim_writeSlice e s3 l _
    | _ :: _ :: _ => exact SimAt.throw _

def ftranslateString (e : HostEnv) (vaddr sz : Nat) : FSysM ByteArray := do
  let l ← fsliceLd e vaddr 1 sz
  let b ← freadSlice e l sz
  if !b.validateUTF8 then throw (.failed .syscall)
  return b

theorem sim_translateString (e : HostEnv) (s : FVm) (vaddr sz : Nat) :
    SimAt e s (Sys.translateString vaddr sz) (ftranslateString e vaddr sz) := by
  unfold Sys.translateString ftranslateString
  apply SimAt.bind (sim_sliceLd e s vaddr 1 sz)
  intro l s1
  apply SimAt.bind (sim_readSlice e s1 l sz)
  intro b s2
  apply SimAt.guard
  exact SimAt.pure b

def flog (e : HostEnv) : FSyscall := fun vaddr sz _ _ _ => do
  fcharge (max sz Sys.syscallBaseCost)
  let _ ← ftranslateString e vaddr sz
  fsetR0 0

theorem sim_log (e : HostEnv) (s : FVm) (a b c d f : Nat) :
    SimAt e s (Sys.log a b c d f) (flog e a b c d f) := by
  unfold Sys.log flog
  apply SimAt.bind (sim_charge e s _)
  intro _ s1
  apply SimAt.bind (sim_translateString e s1 a b)
  intro _ s2
  exact sim_setR0 e s2 0

def fsysvarOut (e : HostEnv) (out align sz cost : Nat) (isSlice : Bool := false) :
    FSysM (Option Loc) := do
  fcharge cost
  let ctx ← fgetCtx e
  if ctx.isDeprecated then throw (.failed .syscall)
  if ctx.features.active .syscall_parameter_address_restrictions ∧ out ≥ inputRegionStart.toNat then
    throw (.failed .syscall)
  let [l] ← ftranslateMut1 e { vaddr := out, align, sz, isSlice } | throw (.failed .syscall)
  return l

theorem sim_sysvarOut (e : HostEnv) (s : FVm) (out align sz cost : Nat) (isSlice : Bool) :
    SimAt e s (Sys.sysvarOut out align sz cost isSlice) (fsysvarOut e out align sz cost isSlice) := by
  unfold Sys.sysvarOut fsysvarOut
  apply SimAt.bind (sim_charge e s cost)
  intro _ s1
  apply SimAt.bind (sim_getCtx e s1)
  intro ctx s2
  apply SimAt.guard
  apply SimAt.guard
  apply SimAt.bind (sim_translateMut1 e s2 _)
  intro ls s3
  match ls with
  | [] => exact SimAt.throw _
  | [l] => exact SimAt.pure l
  | _ :: _ :: _ => exact SimAt.throw _

def fgetClock (e : HostEnv) : FSyscall := fun out _ _ _ _ => do
  let l ← fsysvarOut e out 8 40 (Sys.sysvarBaseCost + 40)
  let some c := (← fgetCtx e).sysvars.clock | throw (.failed (.instr .unsupportedSysvar))
  fwriteSlice l c.encode
  fsetR0 0

theorem sim_getClock (e : HostEnv) (s : FVm) (a b c d f : Nat) :
    SimAt e s (Sys.getClock a b c d f) (fgetClock e a b c d f) := by
  unfold Sys.getClock fgetClock
  apply SimAt.bind (sim_sysvarOut e s a 8 40 _ false)
  intro l s1
  apply SimAt.bind (sim_getCtx e s1)
  intro ctx s2
  match ctx.sysvars.clock with
  | none => exact SimAt.throw _
  | some clock =>
    apply SimAt.bind (sim_writeSlice e s2 l _)
    intro _ s3
    exact sim_setR0 e s3 0

def fgetEpochRewards (e : HostEnv) : FSyscall := fun out _ _ _ _ => do
  fcharge (Sys.sysvarBaseCost + EpochRewardsSysvar.vmByteSize)
  let ctx ← fgetCtx e
  if ctx.isDeprecated then throw (.failed .syscall)
  if ctx.features.active .syscall_parameter_address_restrictions ∧ out ≥ inputRegionStart.toNat then
    throw (.failed .syscall)
  let l ← fst e out EpochRewardsSysvar.vmAlignment EpochRewardsSysvar.vmByteSize
  let some b := ctx.sysvars.epochRewards | throw (.failed (.instr .unsupportedSysvar))
  fwriteBytes l b.encodeVm
  fsetR0 0

theorem sim_getEpochRewards (e : HostEnv) (s : FVm) (a b c d f : Nat) :
    SimAt e s (Sys.getEpochRewards a b c d f) (fgetEpochRewards e a b c d f) := by
  unfold Sys.getEpochRewards fgetEpochRewards
  apply SimAt.bind (sim_charge e s _)
  intro _ s1
  apply SimAt.bind (sim_getCtx e s1)
  intro ctx s2
  apply SimAt.guard
  apply SimAt.guard
  apply SimAt.bind (sim_st e s2 a _ _)
  intro l s3
  match ctx.sysvars.epochRewards with
  | none => exact SimAt.throw _
  | some rewards =>
    apply SimAt.bind (sim_writeBytes e s3 l _)
    intro _ s4
    exact sim_setR0 e s4 0

/-! ### Dispatch -/

/-- The host calls implemented on the paged state. Any other name is not
handled here. -/
def fastByName? (e : HostEnv) (name : String) : Option FSyscall :=
  if name = "sol_memcpy_" then some (fmemcpy e)
  else if name = "sol_memset_" then some (fmemset e)
  else if name = "sol_log_" then some (flog e)
  else if name = "sol_get_clock_sysvar" then some (fgetClock e)
  else if name = "sol_get_epoch_rewards_sysvar" then some (fgetEpochRewards e)
  else none

/-- Each fast host call simulates the reference host call registered under
the same name, for every argument and state. -/
theorem fastByName_sound (e : HostEnv) (invoke : Invoker) (name : String) (fsc : FSyscall)
    (h : fastByName? e name = some fsc) :
    ∃ sc, Sys.byName? invoke name = some sc ∧
      ∀ a b c d f s, SimAt e s (sc a b c d f) (fsc a b c d f) := by
  unfold fastByName? at h
  split at h
  · next hn =>
    subst hn
    cases h
    exact ⟨Sys.memcpy, rfl, fun a b c d f s => sim_memcpy e s a b c d f⟩
  · split at h
    · next hn =>
      subst hn
      cases h
      exact ⟨Sys.memset, rfl, fun a b c d f s => sim_memset e s a b c d f⟩
    · split at h
      · next hn =>
        subst hn
        cases h
        exact ⟨Sys.log, rfl, fun a b c d f s => sim_log e s a b c d f⟩
      · split at h
        · next hn =>
          subst hn
          cases h
          exact ⟨Sys.getClock, rfl, fun a b c d f s => sim_getClock e s a b c d f⟩
        · split at h
          · next hn =>
            subst hn
            cases h
            exact ⟨Sys.getEpochRewards, rfl,
              fun a b c d f s => sim_getEpochRewards e s a b c d f⟩
          · cases h

/-- The paged host: name resolution is the reference one; a registered but
unimplemented call yields `none`. -/
def fastHost (f : FeatureSet) (e : HostEnv) : ROHandler := fun key s =>
  match syscallByKey f false (UInt32.ofNat key.toNat) with
  | none => some (.fail (.syscallError .syscall), s)
  | some name =>
    match fastByName? e name with
    | none => none
    | some fsc =>
      let r := runFast (fsc (s.reg[1]).toNat (s.reg[2]).toNat (s.reg[3]).toNat
        (s.reg[4]).toNat (s.reg[5]).toNat) s
      some (r.1.mapError (·.map .syscallError), r.2)

/-- Whenever the paged host answers, the reference handler gives exactly
that status and state, and returns the host context unchanged. -/
theorem fastHost_sound (f : FeatureSet) (e : HostEnv) (invoke : Invoker)
    (key : U32) (s : FVm) (status : Completion Fault) (s' : FVm)
    (h : fastHost f e key s = some (status, s')) :
    syscallHandler f e.cfg invoke key (s.toRef e.img) e.ctx =
      ⟨status, s'.toRef e.img, e.ctx⟩ := by
  unfold fastHost at h
  unfold syscallHandler
  cases hk : syscallByKey f false (UInt32.ofNat key.toNat) with
  | none =>
    simp only [hk, Option.some.injEq, Prod.mk.injEq] at h
    obtain ⟨h1, h2⟩ := h
    subst h1 h2
    rfl
  | some name =>
    simp only [hk] at h
    cases hf : fastByName? e name with
    | none =>
      simp only [hf] at h
      cases h
    | some fsc =>
      simp only [hf, Option.some.injEq, Prod.mk.injEq] at h
      obtain ⟨h1, h2⟩ := h
      obtain ⟨sc, hsc, hsim⟩ := fastByName_sound e invoke name fsc hf
      have hrun := hsim (s.reg[1]).toNat (s.reg[2]).toNat (s.reg[3]).toNat (s.reg[4]).toNat
        (s.reg[5]).toNat s
      unfold SimAt at hrun
      simp only [hsc]
      show (let r := runRef (sc (s.reg[1]).toNat (s.reg[2]).toNat (s.reg[3]).toNat
          (s.reg[4]).toNat (s.reg[5]).toNat) (e.st s);
        (⟨r.1.mapError (·.map .syscallError), r.2.vm, r.2.ctx⟩ : Outcome InvokeCtx)) = _
      rw [hrun, ← h1, ← h2]
      rfl

end ThusFast
