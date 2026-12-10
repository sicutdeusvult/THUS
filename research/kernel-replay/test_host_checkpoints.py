import copy
import struct
import unittest
from verify_host_checkpoints import verify_host

def fixture():
    ins=dict(programIdx=0,data=[5,0,0,0],accounts=[[1,0,True,False],[2,1,False,False]])
    c=[1,2,3,4,5];r=[3480,0x4000000000000000,50];e=[0,0,[0]*32,0,0,0,False]
    sv=dict(clock=dict(data=list(struct.pack("<QqQQq",*c)),value=c),
            rent=dict(data=list(struct.pack("<QQB",*r)),value=r),
            epochRewards=dict(data=[0]*81,value=e),
            epochSchedule=None,slotHashes=None,stakeHistory=None,lastRestartSlot=None,recentBlockhashes=None)
    return dict(schema="thus-native-host-v1",case="unsigned",stepAttempts=0,terminal=False,
        kernelChecked=False,features=[[i,i<253,0] for i in range(313)],
        txn=dict(keys=[[0]*32]*3,accounts=[dict(lamports=1,owner=[0]*32,executable=False,data=[])]*3,
            resizeDelta=0,returnData=dict(programId=[0]*32,data=[]),stack=[],trace=[],currentIdx=0,
            txnInstrData=[ins["data"]]),instr=ins,isDeprecated=False,heapSz=0,sysvars=sv,
        accMetas=[[0,0,0,0,0,0,None]]*2,regions=[],epochStakes="unavailable")

class HostTests(unittest.TestCase):
    def test_exact_shape(self):
        verify_host(fixture(),"unsigned",0,False)
    def test_missing_context(self):
        v=fixture();del v["txn"]["trace"]
        with self.assertRaises(ValueError):verify_host(v,"unsigned",0,False)
    def test_wrong_sysvar_bytes(self):
        v=fixture();v["sysvars"]["clock"]["data"][0]=9
        with self.assertRaises(ValueError):verify_host(v,"unsigned",0,False)
    def test_duplicate_feature(self):
        v=fixture();v["features"][1][0]=0
        with self.assertRaises(ValueError):verify_host(v,"unsigned",0,False)
    def test_missing_meta(self):
        v=fixture();v["accMetas"].pop()
        with self.assertRaises(ValueError):verify_host(v,"unsigned",0,False)
    def test_false_terminal(self):
        with self.assertRaises(ValueError):verify_host(fixture(),"unsigned",0,True)
