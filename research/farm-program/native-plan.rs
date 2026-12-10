//! Dependency-free native transition candidate, not an sBPF program.
//! Callers must authenticate accounts, PDA, signer, clock and CPI externally.
type R<T> = Result<T, ()>;
#[cfg(any(test, feature = "runtime"))]
#[path = "native-invocation.rs"]
mod native_invocation;
#[derive(Clone, Debug)]
struct Farm {
    id:u64, start:u64, end:u64, num:u64, den:u64, slot:u64,
    next:u64, principal:u64, free:u64, reserved:u64,
}
#[derive(Clone, Debug)]
struct Position {
    id:u64, principal:u64, opened:u64, reserved:u64, owner:[u8;32], closed:bool,
}
fn add(a:u64,b:u64)->R<u64>{a.checked_add(b).ok_or(())}
fn sub(a:u64,b:u64)->R<u64>{a.checked_sub(b).ok_or(())}
fn read(b:&[u8],i:usize)->u64 {
    u64::from_le_bytes(b[i..i+8].try_into().expect("fixed layout"))
}
fn write(b:&mut [u8],i:usize,v:u64){b[i..i+8].copy_from_slice(&v.to_le_bytes());}
impl Farm {
    fn check(&self)->R<()>{
        if self.start>=self.end || self.den==0 || self.slot<self.start {return Err(())}
        add(self.free,self.reserved)?; Ok(())
    }
    fn decode(b:&[u8])->R<Self>{
        if b.len()!=88 || &b[..8]!=b"THUSFRM1" {return Err(())}
        let f=Self{id:read(b,8),start:read(b,16),end:read(b,24),num:read(b,32),
            den:read(b,40),slot:read(b,48),next:read(b,56),principal:read(b,64),
            free:read(b,72),reserved:read(b,80)};
        f.check()?; Ok(f)
    }
    fn encode(&self)->[u8;88]{
        let mut b=[0;88]; b[..8].copy_from_slice(b"THUSFRM1");
        for (i,v) in [self.id,self.start,self.end,self.num,self.den,self.slot,self.next,
            self.principal,self.free,self.reserved].into_iter().enumerate(){write(&mut b,8+8*i,v);}
        b
    }
}
impl Position {
    fn decode(b:&[u8])->R<Self>{
        if b.len()!=81 || &b[..8]!=b"THUSPOS1" || b[72]>1 ||
            b[73..].iter().any(|&v|v!=0){return Err(())}
        let p=Self{id:read(b,8),principal:read(b,16),opened:read(b,24),reserved:read(b,32),
            owner:b[40..72].try_into().map_err(|_|())?,closed:b[72]==1};
        if p.principal==0{return Err(())} Ok(p)
    }
    fn encode(&self)->[u8;81]{
        let mut b=[0;81]; b[..8].copy_from_slice(b"THUSPOS1");
        for(i,v) in [self.id,self.principal,self.opened,self.reserved].into_iter().enumerate(){write(&mut b,8+8*i,v);}
        b[40..72].copy_from_slice(&self.owner);b[72]=u8::from(self.closed);b
    }
}
// Let x = principal*num = q*den+r. Then floor(x*t/den) =
// q*t + floor(r*t/den). Both r*t and x fit u128. If t is
// positive and q exceeds u64, the exact result cannot fit u64.
// No overflowing three-factor multiplication and no premature rounding.
fn reward(f:&Farm,p:u64,opened:u64,now:u64)->R<u64>{
    let t=now.min(f.end).saturating_sub(opened);
    if f.den==0{return Err(())} if t==0{return Ok(0)}
    let x=(p as u128)*(f.num as u128);
    let d=f.den as u128;
    let q=u64::try_from(x/d).map_err(|_|())?;
    let whole=q.checked_mul(t).ok_or(())?;
    let frac=u64::try_from(((x%d)*(t as u128))/d).map_err(|_|())?;
    add(whole,frac)
}
type Transfer=(&'static str,&'static str,u64);
struct Plan {farm:Farm,position:Option<Position>,transfers:Vec<Transfer>}
enum Action {Fund(u64),Deposit(u64,u64),Exit(u64)}
fn plan(mut f:Farm,a:Action,owner:[u8;32],signed:bool,slot:u64,p:Option<Position>)->R<Plan>{
    f.check()?;
    if !signed || slot<f.slot{return Err(())}
    f.slot=slot;
    let (position,transfers)=match a {
        Action::Fund(n)=>{
            if n==0 || p.is_some(){return Err(())}
            f.free=add(f.free,n)?;
            (None,vec![("user","rewards",n)])
        }
        Action::Deposit(id,n)=>{
            if n==0 || slot>=f.end || p.is_some() || id!=f.next{return Err(())}
            let cap=reward(&f,n,slot,f.end)?;
            f.free=sub(f.free,cap)?;
            f.next=add(f.next,1)?;
            f.principal=add(f.principal,n)?;
            f.reserved=add(f.reserved,cap)?;
            (Some(Position{id,principal:n,opened:slot,reserved:cap,owner,closed:false}),
                vec![("user","principal",n)])
        }
        Action::Exit(id)=>{
            let mut p=p.ok_or(())?;
            if p.closed || p.id!=id || id>=f.next || p.owner!=owner ||
                p.opened<f.start || p.opened>=f.end || slot<p.opened{return Err(())}
            if p.reserved!=reward(&f,p.principal,p.opened,f.end)?{return Err(())}
            let paid=reward(&f,p.principal,p.opened,slot)?;
            f.principal=sub(f.principal,p.principal)?;
            f.reserved=sub(f.reserved,p.reserved)?;
            f.free=add(f.free,sub(p.reserved,paid)?)?;
            let mut transfers=vec![("principal","user",p.principal)];
            if paid>0{transfers.push(("rewards","user",paid));}
            p.closed=true;
            (Some(p),transfers)
        }
    };
    f.check()?; Ok(Plan{farm:f,position,transfers})
}
// Hex CLI only for local differential evidence; never submitted to a chain.
fn hex(b:&[u8])->String{b.iter().map(|x|format!("{x:02x}")).collect()}
fn unhex(s:&str)->R<Vec<u8>>{
    if s.len()%2!=0 || !s.bytes().all(|c|c.is_ascii_digit()||(b'a'..=b'f').contains(&c)){return Err(())}
    (0..s.len()).step_by(2).map(|i|u8::from_str_radix(&s[i..i+2],16).map_err(|_|())).collect()
}
fn run(a:&[String])->R<Plan>{
    if a.len()!=8{return Err(())}
    let f=Farm::decode(&unhex(&a[0])?)?;
    let p=if a[1]=="-"{None}else{Some(Position::decode(&unhex(&a[1])?)?)};
    let owner=unhex(&a[2])?.try_into().map_err(|_|())?;
    let signed=match a[3].as_str(){"1"=>true,"0"=>false,_=>return Err(())};
    let slot=a[4].parse().map_err(|_|())?;
    let id=a[6].parse().map_err(|_|())?;
    let n=a[7].parse().map_err(|_|())?;
    let act=match a[5].as_str(){"fund"=>Action::Fund(n),"deposit"=>Action::Deposit(id,n),
        "exit"=>Action::Exit(id),_=>return Err(())};
    plan(f,act,owner,signed,slot,p)
}
fn main(){
    match run(&std::env::args().skip(1).collect::<Vec<_>>()){
        Err(())=>{println!("reject");std::process::exit(1);}
        Ok(p)=>{
            println!("{}",hex(&p.farm.encode()));
            println!("{}",p.position.map(|p|hex(&p.encode())).unwrap_or_else(||"-".into()));
            for (from,to,n) in p.transfers{println!("{from}:{to}:{n}");}
        }
    }
}
#[cfg(test)]
mod tests{
    use super::*;
    fn terms(num:u64,den:u64)->Farm{Farm{id:0,start:0,end:u64::MAX,num,den,slot:0,next:0,principal:0,free:0,reserved:0}}
    #[test] fn exact_arithmetic(){
        let m=u64::MAX;
        assert_eq!(reward(&terms(m,m),1,0,m),Ok(m));
        assert_eq!(reward(&terms(m,1),m,0,0),Ok(0));
        assert_eq!(reward(&terms(m,1),m,0,1),Err(()));
        assert_eq!(reward(&terms(2,3),1,0,2),Ok(1));
        assert_eq!(reward(&terms(m,m),m,0,1),Ok(m));
        assert_eq!(reward(&terms(m,m),m,0,2),Err(()));
        assert_eq!(reward(&terms(m,m-1),m-2,0,1),Ok(m-2));
    }
}
