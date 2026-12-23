import { EncodedOperandTypes } from "./EncodedOperandTypes"

export enum DecodedOperandTypes {
    NO = 0,
    IMMEDIATE = 1 << 0,
    REGISTER_DIRECT = 1 << 1,
    REGISTER_INDIRECT = 1 << 2,
    MEMORY_ADDRESS = 1 << 3,
}

export namespace DecodedOperandTypes {
	export const ALL =
        DecodedOperandTypes.IMMEDIATE |
        DecodedOperandTypes.REGISTER_DIRECT |
        DecodedOperandTypes.REGISTER_INDIRECT |
        DecodedOperandTypes.MEMORY_ADDRESS;

	export function fromEncodedOperandTypes(encodedOperandTypes: EncodedOperandTypes): DecodedOperandTypes {
        const type = encodedOperandTypes & 0b0111;
        return type === 0 ? DecodedOperandTypes.NO : 1 << (type - 1);	
	}
}