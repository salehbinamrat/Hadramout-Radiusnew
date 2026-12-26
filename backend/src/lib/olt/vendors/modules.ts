import * as huawei from './huawei';
import * as zte from './zte';
import * as fiberhome from './fiberhome';
import * as bdcom from './bdcom';
import * as raisecom from './raisecom';
import * as hioso from './hioso';
import * as cdata from './cdata';
import * as hsgq from './hsgq';
import * as vsol from './vsol';
import * as dasan from './dasan';

export type VendorModule = typeof huawei;

/** The reader for a saved vendor name. Unknown names keep the long-standing Huawei default. */
export function getVendorModule(vendor: string | null | undefined): VendorModule {
  switch (vendor?.toLowerCase()) {
    case 'zte':       return zte as unknown as VendorModule;
    case 'fiberhome': return fiberhome as unknown as VendorModule;
    case 'bdcom':     return bdcom as unknown as VendorModule;
    case 'raisecom':  return raisecom as unknown as VendorModule;
    case 'hioso':     return hioso as unknown as VendorModule;
    case 'cdata':
    case 'c-data':    return cdata as unknown as VendorModule;
    case 'hsgq':      return hsgq as unknown as VendorModule;
    case 'vsol':
    case 'v-sol':     return vsol as unknown as VendorModule;
    case 'dasan':     return dasan as unknown as VendorModule;
    default:          return huawei;
  }
}
