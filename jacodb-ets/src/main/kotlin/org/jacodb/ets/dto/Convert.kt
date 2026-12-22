/*
 *  Copyright 2022 UnitTestBot contributors (utbot.org)
 * <p>
 *  Licensed under the Apache License, Version 2.0 (the "License");
 *  you may not use this file except in compliance with the License.
 *  You may obtain a copy of the License at
 * <p>
 *  http://www.apache.org/licenses/LICENSE-2.0
 * <p>
 *  Unless required by applicable law or agreed to in writing, software
 *  distributed under the License is distributed on an "AS IS" BASIS,
 *  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 *  See the License for the specific language governing permissions and
 *  limitations under the License.
 */

package org.jacodb.ets.dto

import java.math.BigInteger

import mu.KotlinLogging
import org.jacodb.ets.model.EtsDefineDataPropertyStmt
import org.jacodb.ets.model.EtsPropertyRef
import org.jacodb.ets.model.EtsToPropertyKeyExpr
import org.jacodb.ets.model.EtsToNumericExpr
import org.jacodb.ets.toArrayType
import org.jacodb.ets.model.BasicBlock
import org.jacodb.ets.model.EtsAddExpr
import org.jacodb.ets.model.EtsAliasType
import org.jacodb.ets.model.EtsAndExpr
import org.jacodb.ets.model.EtsAnyType
import org.jacodb.ets.model.EtsArrayAccess
import org.jacodb.ets.model.EtsAssignStmt
import org.jacodb.ets.model.EtsRequireObjectCoercibleExpr
import org.jacodb.ets.model.EtsDefineAccessorStmt
import org.jacodb.ets.model.EtsCopyDataPropertiesStmt
import org.jacodb.ets.model.EtsAwaitExpr
import org.jacodb.ets.model.EtsBitAndExpr
import org.jacodb.ets.model.EtsBitNotExpr
import org.jacodb.ets.model.EtsBitOrExpr
import org.jacodb.ets.model.EtsBitXorExpr
import org.jacodb.ets.model.EtsBlockCfg
import org.jacodb.ets.model.EtsBooleanConstant
import org.jacodb.ets.model.EtsBigIntConstant
import org.jacodb.ets.model.EtsBigIntType
import org.jacodb.ets.model.EtsBooleanLiteralType
import org.jacodb.ets.model.EtsBooleanType
import org.jacodb.ets.model.EtsCallExpr
import org.jacodb.ets.model.EtsCallStmt
import org.jacodb.ets.model.EtsCastExpr
import org.jacodb.ets.model.EtsCaughtExceptionRef
import org.jacodb.ets.model.EtsClass
import org.jacodb.ets.model.EtsClassCategory
import org.jacodb.ets.model.EtsClassImpl
import org.jacodb.ets.model.EtsClassSignature
import org.jacodb.ets.model.EtsClassType
import org.jacodb.ets.model.EtsClassValueRef
import org.jacodb.ets.model.EtsClassValueType
import org.jacodb.ets.model.EtsClosureFieldRef
import org.jacodb.ets.model.EtsConstant
import org.jacodb.ets.model.EtsDecorator
import org.jacodb.ets.model.EtsDeleteExpr
import org.jacodb.ets.model.EtsDivExpr
import org.jacodb.ets.model.EtsEntity
import org.jacodb.ets.model.EtsEnumValueType
import org.jacodb.ets.model.EtsEqExpr
import org.jacodb.ets.model.EtsExpExpr
import org.jacodb.ets.model.EtsExportInfo
import org.jacodb.ets.model.EtsExportType
import org.jacodb.ets.model.EtsExpr
import org.jacodb.ets.model.EtsField
import org.jacodb.ets.model.EtsFieldImpl
import org.jacodb.ets.model.EtsFieldRef
import org.jacodb.ets.model.EtsFieldSignature
import org.jacodb.ets.model.EtsFile
import org.jacodb.ets.model.EtsFileSignature
import org.jacodb.ets.model.EtsFunctionType
import org.jacodb.ets.model.EtsGenericType
import org.jacodb.ets.model.EtsGlobalRef
import org.jacodb.ets.model.EtsGtEqExpr
import org.jacodb.ets.model.EtsGtExpr
import org.jacodb.ets.model.EtsIfStmt
import org.jacodb.ets.model.EtsImportInfo
import org.jacodb.ets.model.EtsImportType
import org.jacodb.ets.model.EtsInExpr
import org.jacodb.ets.model.EtsInstanceCallExpr
import org.jacodb.ets.model.EtsInstanceFieldRef
import org.jacodb.ets.model.EtsInstanceOfExpr
import org.jacodb.ets.model.EtsIntersectionType
import org.jacodb.ets.model.EtsLeftShiftExpr
import org.jacodb.ets.model.EtsLocal
import org.jacodb.ets.model.EtsLValue
import org.jacodb.ets.model.EtsLocalSignature
import org.jacodb.ets.model.EtsLtEqExpr
import org.jacodb.ets.model.EtsLtExpr
import org.jacodb.ets.model.EtsMethod
import org.jacodb.ets.model.EtsMethodImpl
import org.jacodb.ets.model.EtsMethodParameter
import org.jacodb.ets.model.EtsMethodSignature
import org.jacodb.ets.model.EtsModifiers
import org.jacodb.ets.model.EtsMulExpr
import org.jacodb.ets.model.EtsNamespace
import org.jacodb.ets.model.EtsNamespaceSignature
import org.jacodb.ets.model.EtsNegExpr
import org.jacodb.ets.model.EtsNeverType
import org.jacodb.ets.model.EtsNewArrayExpr
import org.jacodb.ets.model.EtsNewExpr
import org.jacodb.ets.model.EtsTemplateObjectExpr
import org.jacodb.ets.model.EtsNewClassExpr
import org.jacodb.ets.model.EtsSpreadExpansionExpr
import org.jacodb.ets.model.EtsNopStmt
import org.jacodb.ets.model.EtsNotEqExpr
import org.jacodb.ets.model.EtsNotExpr
import org.jacodb.ets.model.EtsNullConstant
import org.jacodb.ets.model.EtsNullType
import org.jacodb.ets.model.EtsNullishCoalescingExpr
import org.jacodb.ets.model.EtsNumberConstant
import org.jacodb.ets.model.EtsNumberLiteralType
import org.jacodb.ets.model.EtsNumberType
import org.jacodb.ets.model.EtsOrExpr
import org.jacodb.ets.model.EtsParameterRef
import org.jacodb.ets.model.EtsPreDecExpr
import org.jacodb.ets.model.EtsPreIncExpr
import org.jacodb.ets.model.EtsPtrCallExpr
import org.jacodb.ets.model.EtsRawEntity
import org.jacodb.ets.model.EtsRawStmt
import org.jacodb.ets.model.EtsRawType
import org.jacodb.ets.model.EtsRemExpr
import org.jacodb.ets.model.EtsReturnStmt
import org.jacodb.ets.model.EtsRightShiftExpr
import org.jacodb.ets.model.EtsStaticCallExpr
import org.jacodb.ets.model.EtsStaticFieldRef
import org.jacodb.ets.model.EtsStmt
import org.jacodb.ets.model.EtsStmtLocation
import org.jacodb.ets.model.EtsSourceSpan
import org.jacodb.ets.model.EtsStrictEqExpr
import org.jacodb.ets.model.EtsStrictNotEqExpr
import org.jacodb.ets.model.EtsStringConstant
import org.jacodb.ets.model.EtsStringLiteralType
import org.jacodb.ets.model.EtsStringType
import org.jacodb.ets.model.EtsSymbolType
import org.jacodb.ets.model.EtsSubExpr
import org.jacodb.ets.model.EtsThis
import org.jacodb.ets.model.EtsThrowStmt
import org.jacodb.ets.model.EtsTupleType
import org.jacodb.ets.model.EtsType
import org.jacodb.ets.model.EtsTypeOfExpr
import org.jacodb.ets.model.EtsUnaryPlusExpr
import org.jacodb.ets.model.EtsUnclearRefType
import org.jacodb.ets.model.EtsUndefinedConstant
import org.jacodb.ets.model.EtsUndefinedType
import org.jacodb.ets.model.EtsUnionType
import org.jacodb.ets.model.EtsUnknownType
import org.jacodb.ets.model.EtsUnsignedRightShiftExpr
import org.jacodb.ets.model.EtsValue
import org.jacodb.ets.model.EtsVoidType
import org.jacodb.ets.model.EtsWellKnownSymbol
import org.jacodb.ets.model.EtsYieldExpr

private val logger = KotlinLogging.logger {}

private val ClassSignatureDto.declaringFileName: String
    get() = declaringFile.fileName

private val MethodSignatureDto.declaringFileName: String
    get() = declaringClass.declaringFileName

private val NamespaceSignatureDto.declaringFileName: String
    get() = declaringFile.fileName

data class StmtOriginKey(val blockId: Int, val stmtIndex: Int)

class EtsMethodBuilder(
    signature: EtsMethodSignature,
    typeParameters: List<EtsType> = emptyList(),
    modifiers: EtsModifiers = EtsModifiers.EMPTY,
    decorators: List<EtsDecorator> = emptyList(),
    locals: List<EtsLocal> = emptyList(),
    private val stmtOrigins: Map<StmtOriginKey, EtsSourceSpan> = emptyMap(),
    isStrictMode: Boolean? = null,
) {
    private val locals = locals.toMutableList()
    private val occupiedLocalNames = this.locals.mapTo(mutableSetOf()) { it.name }

    private val method = EtsMethodImpl(
        signature = signature,
        typeParameters = typeParameters,
        modifiers = modifiers,
        decorators = decorators,
        isStrictMode = isStrictMode,
    ).also {
        it.body.locals = this.locals
    }

    private lateinit var currentStmts: MutableList<EtsStmt>

    private var freeTempLocal: Int = 0

    private var currentOrigin: EtsSourceSpan? = null

    private fun newTempLocal(): EtsLocal {
        var name = "_tmp${freeTempLocal++}"
        while (!occupiedLocalNames.add(name)) {
            name = "_tmp${freeTempLocal++}"
        }

        val local = EtsLocal(name)
        this@EtsMethodBuilder.locals += local
        return local
    }

    private fun loc(): EtsStmtLocation {
        return EtsStmtLocation.stub(method, currentOrigin)
    }

    // Only statements emitted while converting a source statement inherit its origin;
    // synthetic CFG statements emitted outside this scope remain originless.
    private inline fun <T> withOrigin(origin: EtsSourceSpan?, action: () -> T): T {
        val previous = currentOrigin
        currentOrigin = origin
        return try {
            action()
        } finally {
            currentOrigin = previous
        }
    }

    private var built: Boolean = false

    fun build(cfgDto: CfgDto): EtsMethod {
        require(!built) { "Method has already been built" }
        val cfg = cfgDto.toEtsCfg()
        method.body.cfg = cfg
        built = true
        return method
    }

    private fun ensureLocal(entity: EtsEntity): EtsLocal {
        if (entity is EtsLocal) {
            return entity
        }
        val newLocal = newTempLocal()
        currentStmts += EtsAssignStmt(
            location = loc(),
            lhv = newLocal,
            rhv = entity,
        )
        return newLocal
    }

    private fun ensureOneAddress(entity: EtsEntity): EtsValue {
        if (entity is EtsExpr || entity is EtsFieldRef || entity is EtsArrayAccess || entity is EtsPropertyRef) {
            return ensureLocal(entity)
        } else {
            if (entity !is EtsValue) {
                logger.error {
                    "Expected EtsValue, but got ${entity::class.java}: $entity\nMethod: $method"
                }
                error("Expected EtsValue, but got ${entity::class.java}")
            }
            return entity
        }
    }

    private fun StmtDto.toEtsStmt(): EtsStmt = when (this) {
        is NopStmtDto -> {
            EtsNopStmt(location = loc())
        }

        is AssignStmtDto -> {
            val lhv = left.toEtsEntity().let {
                // Drop cast on LHV
                if (it is EtsCastExpr) {
                    it.arg
                } else {
                    it
                }
            }
            if (lhv !is EtsLValue) {
                logger.error {
                    "LHV of AssignStmt should be EtsLValue, but got ${lhv::class.java}: $lhv\nMethod: $method\nStmt: $this"
                }
                error("LHV of AssignStmt should be EtsLValue, but got ${lhv::class.java}")
            }
            val rhv = right.toEtsEntity().let { rhv ->
                if (lhv is EtsLocal) {
                    if (rhv is EtsCastExpr && rhv.arg is EtsExpr) {
                        EtsCastExpr(ensureLocal(rhv.arg), rhv.type)
                    } else {
                        rhv
                    }
                } else if (rhv is EtsCastExpr || rhv is EtsNewExpr) {
                    rhv
                } else {
                    ensureOneAddress(rhv)
                }
            }
            EtsAssignStmt(
                location = loc(),
                lhv = lhv,
                rhv = rhv,
            )
        }

        is DefineDataPropertyStmtDto -> EtsDefineDataPropertyStmt(
            location = loc(),
            target = (target as LocalDto).toEtsLocal(),
            key = ensureOneAddress(key.toEtsEntity()),
            value = ensureOneAddress(value.toEtsEntity()),
        )

        is CopyDataPropertiesStmtDto -> {
            val targetLocal = target as? LocalDto
                ?: error("CopyDataPropertiesStmt target must be LocalDto")
            EtsCopyDataPropertiesStmt(
                location = loc(),
                target = targetLocal.toEtsLocal(),
                source = ensureOneAddress(source.toEtsEntity()),
                excludedKeys = excludedKeys.map { ensureOneAddress(it.toEtsEntity()) },
                throwOnNullishSource = throwOnNullishSource,
            )
        }

        is DefineAccessorStmtDto -> EtsDefineAccessorStmt(
            location = loc(),
            target = (target as LocalDto).toEtsLocal(),
            key = ensureOneAddress(key.toEtsEntity()),
            getter = ensureOneAddress(getter.toEtsEntity()),
        )

        is CallStmtDto -> {
            val expr = expr.toEtsEntity()
            if (expr !is EtsCallExpr) {
                logger.error {
                    "Expr in CallStmt should be EtsCallExpr, but got ${expr::class.java}: $expr\nMethod: $method\nStmt: $this"
                }
                error("Expr in CallStmt should be EtsCallExpr, but got ${expr::class.java}")
            }
            EtsCallStmt(
                location = loc(),
                expr = expr,
            )
        }

        is ReturnStmtDto -> {
            val returnValue = ensureLocal(arg.toEtsEntity())
            EtsReturnStmt(
                location = loc(),
                returnValue = returnValue,
            )
        }

        is ReturnVoidStmtDto -> {
            EtsReturnStmt(
                location = loc(),
                returnValue = null,
            )
        }

        is ThrowStmtDto -> {
            val exception = ensureLocal(arg.toEtsEntity())
            EtsThrowStmt(
                location = loc(),
                exception = exception,
            )
        }

        is IfStmtDto -> {
            val condition = ensureLocal(condition.toEtsEntity())
            EtsIfStmt(
                location = loc(),
                condition = condition,
            )
        }

        is RawStmtDto -> {
            EtsRawStmt(
                location = loc(),
                kind = kind,
                extra = extra,
            )
        }
    }

    private fun ValueDto.toEtsEntity(): EtsEntity = when (this) {
        is LocalDto -> toEtsLocal()

        is ClassValueRefDto -> {
            require(type is ClassValueTypeDto && signature == type.signature) {
                "ClassValueRef signature and type must match"
            }
            EtsClassValueRef(signature.toEtsClassSignature())
        }

        is ConstantDto -> toEtsConstant()

        is NewExprDto -> EtsNewExpr(
            type = classType.toEtsType(),
            constructorValue = constructorValue?.toEtsEntity() as EtsValue?,
        )

        is SpreadExpansionExprDto -> EtsSpreadExpansionExpr(
            iterable = ensureOneAddress(iterable.toEtsEntity()),
            expectedCount = expectedCount,
        )

        is ToPropertyKeyExprDto -> EtsToPropertyKeyExpr(
            arg = ensureOneAddress(arg.toEtsEntity()),
        )

        is ToNumericExprDto -> EtsToNumericExpr(
            arg = ensureOneAddress(arg.toEtsEntity()),
            type = type.toEtsType(),
        )

        is PropertyRefDto -> EtsPropertyRef(
            instance = (instance as LocalDto).toEtsLocal(),
            key = ensureOneAddress(key.toEtsEntity()),
            type = type.toEtsType(),
        )

        is NewClassExprDto -> EtsNewClassExpr(signature.toEtsClassSignature())

        is TemplateObjectExprDto -> EtsTemplateObjectExpr(
            siteId = siteId,
            cooked = cooked,
            raw = raw,
            type = type.toEtsType(),
        )

        is RequireObjectCoercibleExprDto -> EtsRequireObjectCoercibleExpr(
            arg = ensureOneAddress(arg.toEtsEntity()),
            type = type.toEtsType(),
        )

        is NewArrayExprDto -> EtsNewArrayExpr(
            elementType = elementType.toEtsType(),
            size = size.toEtsEntity(),
        )

        is DeleteExprDto -> EtsDeleteExpr(
            arg = arg.toEtsEntity(),
        )

        is AwaitExprDto -> EtsAwaitExpr(
            arg = ensureLocal(arg.toEtsEntity()),
            type = type.toEtsType(),
        )

        is YieldExprDto -> EtsYieldExpr(
            arg = arg.toEtsEntity(),
            type = type.toEtsType(),
            isDelegating = isDelegating,
        )

        is TypeOfExprDto -> EtsTypeOfExpr(
            arg = arg.toEtsEntity(),
        )

        is InstanceOfExprDto -> EtsInstanceOfExpr(
            arg = arg.toEtsEntity(),
            checkType = checkType?.toEtsType(),
            checkValue = checkValue?.toEtsEntity(),
        )

        is CastExprDto -> EtsCastExpr(
            arg = arg.toEtsEntity(),
            type = type.toEtsType(),
        )

        is UnaryOperationDto -> {
            val arg = arg.toEtsEntity()
            val type = type.toEtsType()
            when (op) {
                Ops.Unary.NOT -> EtsNotExpr(arg)
                Ops.Unary.BIT_NOT -> EtsBitNotExpr(arg, type)
                Ops.Unary.MINUS -> EtsNegExpr(arg, type)
                Ops.Unary.PLUS -> EtsUnaryPlusExpr(arg, type)
                Ops.Unary.INC -> EtsPreIncExpr(arg, type)
                Ops.Unary.DEC -> EtsPreDecExpr(arg, type)
                else -> error("Unknown unop: '$op'")
            }
        }

        is BinaryOperationDto -> {
            val left = left.toEtsEntity()
            val right = right.toEtsEntity()
            val type = type.toEtsType()
            when (op) {
                Ops.Binary.ADD -> EtsAddExpr(left, right, type)
                Ops.Binary.SUB -> EtsSubExpr(left, right, type)
                Ops.Binary.MUL -> EtsMulExpr(left, right, type)
                Ops.Binary.DIV -> EtsDivExpr(left, right, type)
                Ops.Binary.MOD -> EtsRemExpr(left, right, type)
                Ops.Binary.EXP -> EtsExpExpr(left, right, type)
                Ops.Binary.BIT_AND -> EtsBitAndExpr(left, right, type)
                Ops.Binary.BIT_OR -> EtsBitOrExpr(left, right, type)
                Ops.Binary.BIT_XOR -> EtsBitXorExpr(left, right, type)
                Ops.Binary.LSH -> EtsLeftShiftExpr(left, right, type)
                Ops.Binary.RSH -> EtsRightShiftExpr(left, right, type)
                Ops.Binary.URSH -> EtsUnsignedRightShiftExpr(left, right, type)
                Ops.Binary.AND -> EtsAndExpr(left, right, type)
                Ops.Binary.OR -> EtsOrExpr(left, right, type)
                Ops.Binary.NULLISH -> EtsNullishCoalescingExpr(left, right, type)
                else -> error("Unknown binop: $op")
            }
        }

        is RelationOperationDto -> {
            val left = left.toEtsEntity()
            val right = right.toEtsEntity()
            // Note: `type` is ignored here!
            when (op) {
                Ops.Relational.EQ -> EtsEqExpr(left, right)
                Ops.Relational.NOT_EQ -> EtsNotEqExpr(left, right)
                Ops.Relational.STRICT_EQ -> EtsStrictEqExpr(left, right)
                Ops.Relational.STRICT_NOT_EQ -> EtsStrictNotEqExpr(left, right)
                Ops.Relational.LT -> EtsLtExpr(left, right)
                Ops.Relational.LT_EQ -> EtsLtEqExpr(left, right)
                Ops.Relational.GT -> EtsGtExpr(left, right)
                Ops.Relational.GT_EQ -> EtsGtEqExpr(left, right)
                Ops.Relational.IN -> EtsInExpr(left, right)
                else -> error("Unknown relop: $op")
            }
        }

        is InstanceCallExprDto -> EtsInstanceCallExpr(
            instance = (instance as LocalDto).toEtsLocal(), // safe cast
            callee = method.toEtsMethodSignature(),
            args = args.map { ensureLocal(it.toEtsEntity()) },
            type = type.toEtsType(),
            isSuperCall = isSuperCall,
            wellKnownSymbol = wellKnownSymbol.toEtsWellKnownSymbol(),
            forwardRestArguments = forwardRestArguments,
        )

        is StaticCallExprDto -> EtsStaticCallExpr(
            callee = method.toEtsMethodSignature(),
            args = args.map { ensureLocal(it.toEtsEntity()) },
            type = type.toEtsType(),
        )

        is PtrCallExprDto -> EtsPtrCallExpr(
            ptr = ensureLocal(ptr.toEtsEntity() as EtsValue), // safe cast
            callee = method.toEtsMethodSignature(),
            args = args.map { ensureLocal(it.toEtsEntity()) },
            type = type.toEtsType(),
            receiver = receiver?.let { ensureLocal(it.toEtsEntity()) },
        )

        is ThisRefDto -> EtsThis(
            type = type.toEtsType(),
        )

        is ParameterRefDto -> EtsParameterRef(
            index = index,
            type = type.toEtsType(),
        )

        is ArrayRefDto -> EtsArrayAccess(
            array = ensureLocal(array.toEtsEntity() as EtsValue), // safe cast
            index = index.toEtsEntity() as EtsValue, // safe cast
            type = type.toEtsType(),
        )

        is FieldRefDto -> toEtsFieldRef()

        is CaughtExceptionRefDto -> EtsCaughtExceptionRef(
            type = type.toEtsType(),
        )

        is GlobalRefDto -> EtsGlobalRef(
            name = name,
            ref = ref?.let { ensureLocal(it.toEtsEntity()) },
        )

        is ClosureFieldRefDto -> EtsClosureFieldRef(
            base = base.toEtsLocal(),
            fieldName = fieldName,
            type = type.toEtsType(),
        )

        is RawValueDto -> EtsRawEntity(
            kind = kind,
            extra = extra,
        )
    }

    private fun FieldRefDto.toEtsFieldRef(): EtsFieldRef {
        return when (this) {
            is InstanceFieldRefDto -> EtsInstanceFieldRef(
                instance = (instance as LocalDto).toEtsLocal(), // safe cast
                field = field.toEtsFieldSignature(),
                type = type.toEtsType(),
            )

            is StaticFieldRefDto -> EtsStaticFieldRef(
                field = field.toEtsFieldSignature(),
                type = type.toEtsType(),
            )
        }
    }

    private fun CfgDto.toEtsCfg(): EtsBlockCfg {
        if (blocks.isEmpty()) {
            return EtsBlockCfg.EMPTY
        }

        val convertedStmtIndexes = mutableMapOf<Int, Map<Int, List<Int>>>()
        val blocks = this.blocks.map { block ->
            currentStmts = mutableListOf()
            val stmtIndexes = mutableMapOf<Int, List<Int>>()
            for ((stmtIndex, stmt) in block.stmts.withIndex()) {
                val firstConvertedIndex = currentStmts.size
                withOrigin(stmtOrigins[StmtOriginKey(block.id, stmtIndex)]) {
                    currentStmts += stmt.toEtsStmt()
                }
                stmtIndexes[stmtIndex] = (firstConvertedIndex..currentStmts.lastIndex)
                    .filter { currentStmts[it].mayThrow() }
            }
            if (currentStmts.isEmpty()) {
                currentStmts += EtsNopStmt(location = loc())
            }
            convertedStmtIndexes[block.id] = stmtIndexes
            BasicBlock(block.id, currentStmts)
        }
        // Note: in DTO, successors for IF stmts are (false, true) branches,
        //       however in all our CFGs we use (true, false) order.
        val successors = this.blocks.associate { it.id to it.successors.asReversed() }
        val exceptionalSuccessors = this.blocks.associate { block ->
            block.id to buildMap {
                for (edge in block.exceptionalSuccessors) {
                    val convertedIndexes = convertedStmtIndexes[block.id]?.get(edge.stmtIndex)
                        ?: error("No converted statement ${edge.stmtIndex} in block ${block.id}")
                    check(convertedIndexes.isNotEmpty()) {
                        "Exceptional statement ${edge.stmtIndex} in block ${block.id} has no throwing instruction"
                    }
                    for (convertedIndex in convertedIndexes) {
                        put(convertedIndex, edge.target)
                    }
                }
            }
        }

        return EtsBlockCfg(
            blocks = blocks,
            successors = successors,
            exceptionalSuccessors = exceptionalSuccessors,
        )
    }

    private fun EtsStmt.mayThrow(): Boolean = when (this) {
        is EtsAssignStmt -> lhv !is EtsLocal || rhv.mayThrow()
        is EtsDefineDataPropertyStmt, is EtsCopyDataPropertiesStmt, is EtsDefineAccessorStmt, is EtsCallStmt, is EtsThrowStmt -> true
        is EtsRawStmt -> true
        is EtsIfStmt, is EtsNopStmt, is EtsReturnStmt -> false
        else -> error("Unknown statement: ${this::class.java}")
    }

    private fun EtsEntity.mayThrow(): Boolean = when (this) {
        is EtsLocal, is EtsConstant, is EtsThis, is EtsParameterRef, is EtsCaughtExceptionRef -> false
        is EtsCastExpr -> arg.mayThrow()
        is EtsTypeOfExpr -> arg.mayThrow()
        is EtsNotExpr -> arg.mayThrow()
        is EtsStrictEqExpr -> left.mayThrow() || right.mayThrow()
        is EtsStrictNotEqExpr -> left.mayThrow() || right.mayThrow()
        is EtsAndExpr -> left.mayThrow() || right.mayThrow()
        is EtsOrExpr -> left.mayThrow() || right.mayThrow()
        is EtsNullishCoalescingExpr -> left.mayThrow() || right.mayThrow()
        // Other expressions and references can invoke coercion, getters, proxies, or calls.
        else -> true
    }
}

fun ClassDto.toEtsClass(enclosingFileName: String = signature.declaringFileName): EtsClass {
    val signature = signature.toEtsClassSignature()
    val typedSuperClass = superClassType?.let { type ->
        val convertedType = type.toEtsType()
        require(convertedType is EtsClassType) { "Invalid superclass type for $signature: $convertedType" }
        convertedType
    }
    val superClassSignature = typedSuperClass?.signature ?: superClassName?.takeIf { it != "" }?.let { name ->
        EtsClassSignature(
            name = name,
            file = EtsFileSignature.UNKNOWN,
        )
    }
    val implementedInterfaces = implementedInterfaceNames.map { name ->
        EtsClassSignature(
            name = name,
            file = EtsFileSignature.UNKNOWN,
        )
    }
    val fields = fields.map { it.toEtsField() }
    val methods = methods.map { it.toEtsMethod(enclosingFileName) }
    val category = category.toEtsClassCategory()
    val typeParameters = typeParameters?.map { it.toEtsType() } ?: emptyList()
    val modifiers = EtsModifiers(modifiers)
    val decorators = decorators.map { it.toEtsDecorator() }

    return EtsClassImpl(
        signature = signature,
        fields = fields,
        methods = methods,
        category = category,
        superClass = superClassSignature,
        superClassType = typedSuperClass,
        implementedInterfaces = implementedInterfaces,
        typeParameters = typeParameters,
        modifiers = modifiers,
        decorators = decorators,
    )
}

fun TypeDto.toEtsType(): EtsType = when (this) {
    is AliasTypeDto -> EtsAliasType(
        name = name,
        originalType = originalType.toEtsType(),
        signature = signature.toEtsLocalSignature(),
    )

    AnyTypeDto -> EtsAnyType

    // Nested array types are folded, matching EtsNewArrayExpr.type and NewArrayExprDto:
    // `T[][]` is ArrayType(T, 2), never ArrayType(ArrayType(T, 1), 1).
    is ArrayTypeDto -> elementType.toEtsType().toArrayType(dimensions)

    BooleanTypeDto -> EtsBooleanType

    BigIntTypeDto -> EtsBigIntType

    is ClassTypeDto -> toEtsClassType()

    is ClassValueTypeDto -> EtsClassValueType(signature.toEtsClassSignature())

    is EnumValueTypeDto -> EtsEnumValueType(
        signature = signature.toEtsClassSignature(),
        name = name,
    )

    is FunctionTypeDto -> EtsFunctionType(
        signature = signature.toEtsMethodSignature(),
        typeParameters = typeParameters.map { it.toEtsType() },
        isArrow = isArrow,
    )

    is GenericTypeDto -> EtsGenericType(
        typeName = name,
        constraint = constraint?.toEtsType(),
        defaultType = this@toEtsType.defaultType?.toEtsType(),
    )

    is IntersectionTypeDto -> EtsIntersectionType(
        types = types.map { it.toEtsType() },
    )

    is LexicalEnvTypeDto -> convertLexicalEnvType(type = this)

    is LexicalEnvTypeRefDto -> resolveLexicalEnvType(id = id)

    is LiteralTypeDto -> when (val literalValue = literal) {
        is PrimitiveLiteralDto.StringLiteral -> EtsStringLiteralType(literalValue.value)
        is PrimitiveLiteralDto.NumberLiteral -> EtsNumberLiteralType(literalValue.value)
        is PrimitiveLiteralDto.BooleanLiteral -> EtsBooleanLiteralType(literalValue.value)
    }

    NeverTypeDto -> EtsNeverType

    NullTypeDto -> EtsNullType

    NumberTypeDto -> EtsNumberType

    StringTypeDto -> EtsStringType

    SymbolTypeDto -> EtsSymbolType

    is TupleTypeDto -> EtsTupleType(
        types = types.map { it.toEtsType() },
    )

    is UnclearReferenceTypeDto -> EtsUnclearRefType(
        name = name,
        typeParameters = typeParameters.map { it.toEtsType() },
    )

    UndefinedTypeDto -> EtsUndefinedType

    is UnionTypeDto -> EtsUnionType(
        types = types.map { it.toEtsType() },
    )

    UnknownTypeDto -> EtsUnknownType

    VoidTypeDto -> EtsVoidType

    is RawTypeDto -> EtsRawType(
        kind = kind,
        extra = extra,
    )
}

fun ClassTypeDto.toEtsClassType(): EtsClassType {
    return EtsClassType(
        signature = signature.toEtsClassSignature(),
        typeParameters = typeParameters.map { it.toEtsType() },
    )
}

fun ConstantDto.toEtsConstant(): EtsConstant {
    return when (val type = type.toEtsType()) {
        EtsStringType -> EtsStringConstant(value = this.value)

        EtsBooleanType -> EtsBooleanConstant(value = value.toBoolean())

        EtsNumberType -> EtsNumberConstant(value = value.toDouble())

        EtsBigIntType -> EtsBigIntConstant(value = BigInteger(value))

        EtsNullType -> EtsNullConstant

        EtsUndefinedType -> EtsUndefinedConstant

        else -> object : EtsConstant {
            val value: String = this@toEtsConstant.value

            override val type: EtsType = type

            override fun toString(): String {
                return value
            }

            override fun <R> accept(visitor: EtsValue.Visitor<R>): R {
                return visitor.visit(this)
            }
        }
    }
}

fun FileSignatureDto.toEtsFileSignature(): EtsFileSignature {
    return EtsFileSignature(
        projectName = projectName,
        fileName = fileName,
    )
}

fun NamespaceSignatureDto.toEtsNamespaceSignature(): EtsNamespaceSignature {
    return EtsNamespaceSignature(
        name = name,
        file = declaringFile.toEtsFileSignature(),
        namespace = declaringNamespace?.toEtsNamespaceSignature(),
    )
}

fun ClassSignatureDto.toEtsClassSignature(): EtsClassSignature {
    return EtsClassSignature(
        name = name,
        file = declaringFile.toEtsFileSignature(),
        namespace = declaringNamespace?.toEtsNamespaceSignature(),
    )
}

fun FieldSignatureDto.toEtsFieldSignature(): EtsFieldSignature {
    return EtsFieldSignature(
        enclosingClass = declaringClass.toEtsClassSignature(),
        name = name,
        type = type.toEtsType(),
        wellKnownSymbol = wellKnownSymbol.toEtsWellKnownSymbol(),
    )
}

fun MethodSignatureDto.toEtsMethodSignature(): EtsMethodSignature {
    return EtsMethodSignature(
        enclosingClass = declaringClass.toEtsClassSignature(),
        name = name,
        parameters = parameters.mapIndexed { index, param ->
            EtsMethodParameter(
                index = index,
                name = param.name,
                type = param.type.toEtsType(),
                isOptional = param.isOptional,
                isRest = param.isRest,
            )
        },
        returnType = returnType.toEtsType(),
        wellKnownSymbol = wellKnownSymbol.toEtsWellKnownSymbol(),
    )
}

private fun String?.toEtsWellKnownSymbol(): EtsWellKnownSymbol? = when (this) {
    null -> null
    "iterator" -> EtsWellKnownSymbol.ITERATOR
    "nodeInspectCustom" -> EtsWellKnownSymbol.NODE_INSPECT_CUSTOM
    else -> error("Unknown intrinsic symbol key: $this")
}

fun LocalSignatureDto.toEtsLocalSignature(): EtsLocalSignature {
    return EtsLocalSignature(
        name = name,
        method = method.toEtsMethodSignature(),
    )
}

fun MethodDto.toEtsMethod(
    enclosingFileName: String = signature.declaringFileName,
): EtsMethod {
    val signature = signature.toEtsMethodSignature()
    val typeParameters = typeParameters?.map { it.toEtsType() } ?: emptyList()
    val modifiers = EtsModifiers(modifiers)
    val decorators = decorators.map { it.toEtsDecorator() }
    if (body != null) {
        val builder = EtsMethodBuilder(
            signature = signature,
            typeParameters = typeParameters,
            modifiers = modifiers,
            decorators = decorators,
            isStrictMode = isStrictMode,
            locals = body.locals.map { it.toEtsLocal() },
            stmtOrigins = body.stmtOrigins.associate { origin ->
                StmtOriginKey(origin.blockId, origin.stmtIndex) to origin.source.toEtsSourceSpan(enclosingFileName)
            },
        )
        return builder.build(body.cfg)
    } else {
        return EtsMethodImpl(
            isStrictMode = isStrictMode,
            signature = signature,
            typeParameters = typeParameters,
            modifiers = modifiers,
            decorators = decorators,
        )
    }
}

/**
 * [fileName] is omitted by frontends for spans of the enclosing file itself
 * (it would otherwise be repeated in every origin entry), so it falls back to
 * [enclosingFileName].
 */
fun SourceSpanDto.toEtsSourceSpan(enclosingFileName: String = ""): EtsSourceSpan = EtsSourceSpan(
    fileName = fileName ?: enclosingFileName,
    startOffset = startOffset,
    endOffset = endOffset,
    startLine = startLine,
    startColumn = startColumn,
    endLine = endLine,
    endColumn = endColumn,
    nodeKind = nodeKind,
)

fun FieldDto.toEtsField(): EtsField {
    return EtsFieldImpl(
        signature = signature.toEtsFieldSignature(),
        modifiers = EtsModifiers(modifiers),
        isOptional = isOptional,
        isDefinitelyAssigned = isDefinitelyAssigned,
        decorators = decorators.map { it.toEtsDecorator() },
    )
}

fun NamespaceDto.toEtsNamespace(enclosingFileName: String = signature.declaringFileName): EtsNamespace {
    val signature = signature.toEtsNamespaceSignature()
    val classes = classes.map { it.toEtsClass(enclosingFileName) }
    val namespaces = namespaces.map { it.toEtsNamespace(enclosingFileName) }

    return EtsNamespace(
        signature = signature,
        classes = classes,
        namespaces = namespaces,
    )
}

fun EtsFileDto.toEtsFile(): EtsFile = withLexicalEnvTypes(types = lexicalEnvTypes) {
    val signature = signature.toEtsFileSignature()
    val classes = classes.map { it.toEtsClass(signature.fileName) }
    val namespaces = namespaces.map { it.toEtsNamespace(signature.fileName) }
    val importInfos = importInfos.map { it.toEtsImportInfo() }
    val exportInfos = exportInfos.map { it.toEtsExportInfo() }

    EtsFile(
        signature = signature,
        classes = classes,
        namespaces = namespaces,
        importInfos = importInfos,
        exportInfos = exportInfos,
    )
}

fun DecoratorDto.toEtsDecorator(): EtsDecorator {
    return EtsDecorator(
        name = kind,
        // TODO: content
        // TODO: param
    )
}

fun LocalDto.toEtsLocal(): EtsLocal {
    return EtsLocal(
        name = name,
        type = type.toEtsType(),
    )
}

fun ImportInfoDto.toEtsImportInfo(): EtsImportInfo {
    return EtsImportInfo(
        name = importName,
        type = when (importType) {
            "Identifier" -> EtsImportType.DEFAULT
            "NamedImports" -> EtsImportType.NAMED
            "NamespaceImport" -> EtsImportType.NAMESPACE
            "" -> EtsImportType.SIDE_EFFECT
            else -> error("Unknown import type: $importType")
        },
        from = importFrom,
        nameBeforeAs = nameBeforeAs,
        modifiers = EtsModifiers(modifiers),
    )
}

fun ExportInfoDto.toEtsExportInfo(): EtsExportInfo {
    return EtsExportInfo(
        name = exportName,
        type = exportType.toEtsExportType(),
        from = exportFrom,
        nameBeforeAs = nameBeforeAs,
        modifiers = EtsModifiers(modifiers),
        isTypeOnly = isTypeOnly,
    )
}

private fun Int.toEtsClassCategory(): EtsClassCategory {
    return when (this) {
        0 -> EtsClassCategory.CLASS
        1 -> EtsClassCategory.STRUCT
        2 -> EtsClassCategory.INTERFACE
        3 -> EtsClassCategory.ENUM
        4 -> EtsClassCategory.TYPE_LITERAL
        5 -> EtsClassCategory.OBJECT
        else -> error("Unknown class category: $this")
    }
}

private fun Int.toEtsExportType(): EtsExportType {
    return when (this) {
        0 -> EtsExportType.NAMESPACE
        1 -> EtsExportType.CLASS
        2 -> EtsExportType.METHOD
        3 -> EtsExportType.LOCAL
        4 -> EtsExportType.TYPE
        9 -> EtsExportType.UNKNOWN
        else -> {
            logger.warn { "Unknown export type value: $this, defaulting to UNKNOWN" }
            EtsExportType.UNKNOWN
        }
    }
}
