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

package org.jacodb.ets.model

import org.jacodb.api.common.cfg.CommonCallExpr
import org.jacodb.api.common.cfg.CommonInstanceCallExpr
import org.jacodb.ets.toArrayType

interface EtsExpr : EtsEntity {
    interface Visitor<out R> {
        fun visit(expr: EtsNewExpr): R
        fun visit(expr: EtsTemplateObjectExpr): R {
            if (this is Default) return defaultVisit(expr)
            error("Cannot handle ${expr::class.java.simpleName}: $expr")
        }
        fun visit(expr: EtsNewClassExpr): R {
            if (this is Default) return defaultVisit(expr)
            error("Cannot handle ${expr::class.java.simpleName}: $expr")
        }
        fun visit(expr: EtsSpreadExpansionExpr): R {
            if (this is Default) return defaultVisit(expr)
            error("Cannot handle ${expr::class.java.simpleName}: $expr")
        }
        fun visit(expr: EtsToPropertyKeyExpr): R {
            if (this is Default) return defaultVisit(expr)
            error("Cannot handle ${expr::class.java.simpleName}: $expr")
        }
        fun visit(expr: EtsToNumericExpr): R {
            if (this is Default) return defaultVisit(expr)
            error("Cannot handle ${expr::class.java.simpleName}: $expr")
        }
        fun visit(expr: EtsRequireObjectCoercibleExpr): R {
            if (this is Default) return defaultVisit(expr)
            error("Cannot handle ${expr::class.java.simpleName}: $expr")
        }
        fun visit(expr: EtsNewArrayExpr): R
        fun visit(expr: EtsCastExpr): R
        fun visit(expr: EtsInstanceOfExpr): R

        // Unary
        fun visit(expr: EtsDeleteExpr): R
        fun visit(expr: EtsAwaitExpr): R
        fun visit(expr: EtsYieldExpr): R
        fun visit(expr: EtsTypeOfExpr): R
        fun visit(expr: EtsVoidExpr): R
        fun visit(expr: EtsNotExpr): R
        fun visit(expr: EtsBitNotExpr): R
        fun visit(expr: EtsNegExpr): R
        fun visit(expr: EtsUnaryPlusExpr): R
        fun visit(expr: EtsPreIncExpr): R
        fun visit(expr: EtsPreDecExpr): R
        fun visit(expr: EtsPostIncExpr): R
        fun visit(expr: EtsPostDecExpr): R

        // Relation
        fun visit(expr: EtsEqExpr): R
        fun visit(expr: EtsNotEqExpr): R
        fun visit(expr: EtsStrictEqExpr): R
        fun visit(expr: EtsStrictNotEqExpr): R
        fun visit(expr: EtsLtExpr): R
        fun visit(expr: EtsLtEqExpr): R
        fun visit(expr: EtsGtExpr): R
        fun visit(expr: EtsGtEqExpr): R
        fun visit(expr: EtsInExpr): R

        // Arithmetic
        fun visit(expr: EtsAddExpr): R
        fun visit(expr: EtsSubExpr): R
        fun visit(expr: EtsMulExpr): R
        fun visit(expr: EtsDivExpr): R
        fun visit(expr: EtsRemExpr): R
        fun visit(expr: EtsExpExpr): R

        // Bitwise
        fun visit(expr: EtsBitAndExpr): R
        fun visit(expr: EtsBitOrExpr): R
        fun visit(expr: EtsBitXorExpr): R
        fun visit(expr: EtsLeftShiftExpr): R
        fun visit(expr: EtsRightShiftExpr): R
        fun visit(expr: EtsUnsignedRightShiftExpr): R

        // Logical
        fun visit(expr: EtsAndExpr): R
        fun visit(expr: EtsOrExpr): R
        fun visit(expr: EtsNullishCoalescingExpr): R

        // Call
        fun visit(expr: EtsInstanceCallExpr): R
        fun visit(expr: EtsStaticCallExpr): R
        fun visit(expr: EtsPtrCallExpr): R

        interface Default<out R> : Visitor<R> {
            override fun visit(expr: EtsNewExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsTemplateObjectExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsNewClassExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsSpreadExpansionExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsToPropertyKeyExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsToNumericExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsRequireObjectCoercibleExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsNewArrayExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsCastExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsInstanceOfExpr): R = defaultVisit(expr)

            override fun visit(expr: EtsDeleteExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsAwaitExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsYieldExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsTypeOfExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsVoidExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsNotExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsBitNotExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsNegExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsUnaryPlusExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsPreIncExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsPreDecExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsPostIncExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsPostDecExpr): R = defaultVisit(expr)

            override fun visit(expr: EtsEqExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsNotEqExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsStrictEqExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsStrictNotEqExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsLtExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsLtEqExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsGtExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsGtEqExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsInExpr): R = defaultVisit(expr)

            override fun visit(expr: EtsAddExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsSubExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsMulExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsDivExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsRemExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsExpExpr): R = defaultVisit(expr)

            override fun visit(expr: EtsBitAndExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsBitOrExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsBitXorExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsLeftShiftExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsRightShiftExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsUnsignedRightShiftExpr): R = defaultVisit(expr)

            override fun visit(expr: EtsAndExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsOrExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsNullishCoalescingExpr): R = defaultVisit(expr)

            override fun visit(expr: EtsInstanceCallExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsStaticCallExpr): R = defaultVisit(expr)
            override fun visit(expr: EtsPtrCallExpr): R = defaultVisit(expr)

            fun defaultVisit(expr: EtsExpr): R
        }
    }

    override fun <R> accept(visitor: EtsEntity.Visitor<R>): R {
        return accept(visitor as Visitor<R>)
    }

    fun <R> accept(visitor: Visitor<R>): R
}

data class EtsNewExpr(
    override val type: EtsType,
    val constructorValue: EtsValue? = null,
) : EtsExpr {
    override fun toString(): String {
        return "new ${constructorValue ?: type}"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

/**
 * Expands a spread operand with ECMAScript GetIterator/IteratorStep/IteratorValue,
 * observing the runtime iterator (including a replaced Symbol.iterator) exactly once.
 * The result is a fresh dense array. The iterator is consumed through completion before
 * the next argument is evaluated. A count different from [expectedCount] is an explicit
 * unsupported consuming-model outcome; it must never truncate, pad, or call the target.
 * Exceptions from obtaining or advancing the iterator retain their JavaScript behavior.
 */
data class EtsSpreadExpansionExpr(
    val iterable: EtsValue,
    val expectedCount: Int,
) : EtsExpr {
    init {
        require(expectedCount >= 0) { "Spread element count must not be negative" }
    }

    override val type: EtsType get() = EtsUnknownType.toArrayType(dimensions = 1)

    override fun toString(): String = "expandSpread($iterable, $expectedCount)"

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R = visitor.visit(this)
}

/** ECMAScript ToPropertyKey (ToPrimitive with string hint, then string or symbol). */
data class EtsToPropertyKeyExpr(val arg: EtsValue) : EtsExpr {
    override val type: EtsType get() = EtsUnknownType

    override fun toString(): String = "toPropertyKey($arg)"

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R = visitor.visit(this)
}

/** ECMAScript ToNumeric: ToPrimitive with a number hint, then Number or unchanged BigInt. */
data class EtsToNumericExpr(
    val arg: EtsValue,
    override val type: EtsType,
) : EtsExpr {
    override fun toString(): String = "toNumeric($arg)"

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R = visitor.visit(this)
}

/** Evaluation of a class expression creates a fresh constructor for [signature]. */
data class EtsNewClassExpr(
    val signature: EtsClassSignature,
) : EtsExpr {
    override val type: EtsType get() = EtsClassValueType(signature)

    override fun toString(): String = "class ${signature.name}"

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R = visitor.visit(this)
}

/**
 * ECMAScript GetTemplateObject. Evaluation returns the same cooked array for this [siteId]
 * within one execution realm. Both arrays are frozen; the cooked array's non-enumerable,
 * non-writable `raw` property points to the raw array. A null cooked entry means undefined.
 */
data class EtsTemplateObjectExpr(
    val siteId: String,
    val cooked: List<String?>,
    val raw: List<String>,
    override val type: EtsType,
) : EtsExpr {
    init {
        require(cooked.size == raw.size) { "Template cooked and raw arrays must have the same length" }
    }

    override fun toString(): String = "templateObject($siteId)"

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R = visitor.visit(this)
}

/** Throws for null/undefined before evaluating any destructuring keys. */
data class EtsRequireObjectCoercibleExpr(
    val arg: EtsValue,
    override val type: EtsType,
) : EtsExpr {
    override fun toString(): String = "requireObjectCoercible($arg)"

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R = visitor.visit(this)
}

data class EtsNewArrayExpr(
    val elementType: EtsType,
    val size: EtsEntity,
) : EtsExpr {
    override val type: EtsType
        get() = elementType.toArrayType(dimensions = 1)

    override fun toString(): String {
        return "new Array<$elementType>($size)"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

data class EtsCastExpr(
    val arg: EtsEntity,
    override val type: EtsType,
) : EtsExpr {
    override fun toString(): String {
        return "$arg as $type"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

data class EtsInstanceOfExpr(
    val arg: EtsEntity,
    val checkType: EtsType?,
    val checkValue: EtsEntity? = null,
) : EtsExpr {
    init {
        require(checkType != null || checkValue != null) { "instanceof requires a type or evaluated constructor" }
    }

    override val type: EtsType
        get() = EtsBooleanType

    override fun toString(): String {
        return "$arg instanceof ${checkValue ?: checkType}"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

interface EtsUnaryExpr : EtsExpr {
    val arg: EtsEntity
}

data class EtsDeleteExpr(
    override val arg: EtsEntity,
) : EtsUnaryExpr {
    override val type: EtsType
        get() = EtsBooleanType

    override fun toString(): String {
        return "delete $arg"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

data class EtsAwaitExpr(
    override val arg: EtsLocal,
    override val type: EtsType,
) : EtsUnaryExpr {
    override fun toString(): String {
        return "await $arg"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

data class EtsYieldExpr(
    override val arg: EtsEntity,
    override val type: EtsType,
    val isDelegating: Boolean = false,
) : EtsUnaryExpr {
    override fun toString(): String {
        return if (isDelegating) "yield* $arg" else "yield $arg"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

data class EtsTypeOfExpr(
    override val arg: EtsEntity,
) : EtsUnaryExpr {
    override val type: EtsType
        get() = EtsStringType

    override fun toString(): String {
        return "typeof $arg"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

data class EtsVoidExpr(
    override val arg: EtsEntity,
) : EtsUnaryExpr {
    override val type: EtsType
        get() = EtsUndefinedType

    override fun toString(): String {
        return "void $arg"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

data class EtsNotExpr(
    override val arg: EtsEntity,
) : EtsUnaryExpr {
    override val type: EtsType
        get() = EtsBooleanType

    override fun toString(): String {
        return "!$arg"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

data class EtsBitNotExpr(
    override val arg: EtsEntity,
    override val type: EtsType,
) : EtsUnaryExpr {
    override fun toString(): String {
        return "~$arg"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

data class EtsNegExpr(
    override val arg: EtsEntity,
    override val type: EtsType,
) : EtsUnaryExpr {
    override fun toString(): String {
        return "-$arg"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

data class EtsUnaryPlusExpr(
    override val arg: EtsEntity,
    override val type: EtsType,
) : EtsUnaryExpr {
    override fun toString(): String {
        return "+$arg"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

data class EtsPreIncExpr(
    override val arg: EtsEntity,
    override val type: EtsType,
) : EtsUnaryExpr {
    override fun toString(): String {
        return "++$arg"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

data class EtsPreDecExpr(
    override val arg: EtsEntity,
    override val type: EtsType,
) : EtsUnaryExpr {
    override fun toString(): String {
        return "--$arg"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

data class EtsPostIncExpr(
    override val arg: EtsEntity,
    override val type: EtsType,
) : EtsUnaryExpr {
    override fun toString(): String {
        return "$arg++"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

data class EtsPostDecExpr(
    override val arg: EtsEntity,
    override val type: EtsType,
) : EtsUnaryExpr {
    override fun toString(): String {
        return "$arg--"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

interface EtsBinaryExpr : EtsExpr {
    val left: EtsEntity
    val right: EtsEntity
}

interface EtsRelationExpr : EtsBinaryExpr {
    override val type: EtsType
        get() = EtsBooleanType
}

data class EtsEqExpr(
    override val left: EtsEntity,
    override val right: EtsEntity,
) : EtsRelationExpr {
    override fun toString(): String {
        return "$left == $right"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

data class EtsNotEqExpr(
    override val left: EtsEntity,
    override val right: EtsEntity,
) : EtsRelationExpr {
    override fun toString(): String {
        return "$left != $right"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

data class EtsStrictEqExpr(
    override val left: EtsEntity,
    override val right: EtsEntity,
) : EtsRelationExpr {
    override fun toString(): String {
        return "$left === $right"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

data class EtsStrictNotEqExpr(
    override val left: EtsEntity,
    override val right: EtsEntity,
) : EtsRelationExpr {
    override fun toString(): String {
        return "$left !== $right"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

data class EtsLtExpr(
    override val left: EtsEntity,
    override val right: EtsEntity,
) : EtsRelationExpr {
    override fun toString(): String {
        return "$left < $right"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

data class EtsLtEqExpr(
    override val left: EtsEntity,
    override val right: EtsEntity,
) : EtsRelationExpr {
    override fun toString(): String {
        return "$left <= $right"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

data class EtsGtExpr(
    override val left: EtsEntity,
    override val right: EtsEntity,
) : EtsRelationExpr {
    override fun toString(): String {
        return "$left > $right"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

data class EtsGtEqExpr(
    override val left: EtsEntity,
    override val right: EtsEntity,
) : EtsRelationExpr {
    override fun toString(): String {
        return "$left >= $right"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

data class EtsInExpr(
    override val left: EtsEntity,
    override val right: EtsEntity,
) : EtsRelationExpr {
    override fun toString(): String {
        return "$left in $right"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

interface EtsArithmeticExpr : EtsBinaryExpr

data class EtsAddExpr(
    override val left: EtsEntity,
    override val right: EtsEntity,
    override val type: EtsType,
) : EtsArithmeticExpr {
    override fun toString(): String {
        return "$left + $right"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

data class EtsSubExpr(
    override val left: EtsEntity,
    override val right: EtsEntity,
    override val type: EtsType,
) : EtsArithmeticExpr {
    override fun toString(): String {
        return "$left - $right"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

data class EtsMulExpr(
    override val left: EtsEntity,
    override val right: EtsEntity,
    override val type: EtsType,
) : EtsArithmeticExpr {
    override fun toString(): String {
        return "$left * $right"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

data class EtsDivExpr(
    override val left: EtsEntity,
    override val right: EtsEntity,
    override val type: EtsType,
) : EtsArithmeticExpr {
    override fun toString(): String {
        return "$left / $right"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

data class EtsRemExpr(
    override val left: EtsEntity,
    override val right: EtsEntity,
    override val type: EtsType,
) : EtsArithmeticExpr {
    override fun toString(): String {
        return "$left % $right"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

data class EtsExpExpr(
    override val left: EtsEntity,
    override val right: EtsEntity,
    override val type: EtsType,
) : EtsArithmeticExpr {
    override fun toString(): String {
        return "$left ** $right"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

interface EtsBitwiseExpr : EtsBinaryExpr

data class EtsBitAndExpr(
    override val left: EtsEntity,
    override val right: EtsEntity,
    override val type: EtsType,
) : EtsBitwiseExpr {
    override fun toString(): String {
        return "$left & $right"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

data class EtsBitOrExpr(
    override val left: EtsEntity,
    override val right: EtsEntity,
    override val type: EtsType,
) : EtsBitwiseExpr {
    override fun toString(): String {
        return "$left | $right"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

data class EtsBitXorExpr(
    override val left: EtsEntity,
    override val right: EtsEntity,
    override val type: EtsType,
) : EtsBitwiseExpr {
    override fun toString(): String {
        return "$left ^ $right"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

data class EtsLeftShiftExpr(
    override val left: EtsEntity,
    override val right: EtsEntity,
    override val type: EtsType,
) : EtsBitwiseExpr {
    override fun toString(): String {
        return "$left << $right"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

// Sign-propagating right shift
data class EtsRightShiftExpr(
    override val left: EtsEntity,
    override val right: EtsEntity,
    override val type: EtsType,
) : EtsBitwiseExpr {
    override fun toString(): String {
        return "$left >> $right"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

// Zero-fill right shift
data class EtsUnsignedRightShiftExpr(
    override val left: EtsEntity,
    override val right: EtsEntity,
    override val type: EtsType,
) : EtsBitwiseExpr {
    override fun toString(): String {
        return "$left >>> $right"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

interface EtsLogicalExpr : EtsBinaryExpr

data class EtsAndExpr(
    override val left: EtsEntity,
    override val right: EtsEntity,
    override val type: EtsType,
) : EtsLogicalExpr {
    override fun toString(): String {
        return "$left && $right"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

data class EtsOrExpr(
    override val left: EtsEntity,
    override val right: EtsEntity,
    override val type: EtsType,
) : EtsLogicalExpr {
    override fun toString(): String {
        return "$left || $right"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

data class EtsNullishCoalescingExpr(
    override val left: EtsEntity,
    override val right: EtsEntity,
    override val type: EtsType,
) : EtsLogicalExpr {
    override fun toString(): String {
        return "$left ?? $right"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

interface EtsCallExpr : EtsExpr, CommonCallExpr {
    val callee: EtsMethodSignature
    override val args: List<EtsLocal>
}

/** Intrinsic symbol keys selected by language operations, independent of source bindings named Symbol. */
enum class EtsWellKnownSymbol { ITERATOR, NODE_INSPECT_CUSTOM }

data class EtsInstanceCallExpr(
    override val instance: EtsLocal,
    override val callee: EtsMethodSignature,
    override val args: List<EtsLocal>,
    override val type: EtsType,
    val wellKnownSymbol: EtsWellKnownSymbol? = null,
    val isSuperCall: Boolean = false,
    val forwardRestArguments: Boolean = false,
) : EtsCallExpr, CommonInstanceCallExpr {
    override fun toString(): String {
        return "call ${instance}.${callee.name}(${args.joinToString()})"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

data class EtsStaticCallExpr(
    override val callee: EtsMethodSignature,
    override val args: List<EtsLocal>,
    override val type: EtsType,
) : EtsCallExpr {
    override fun toString(): String {
        return "static_call ${callee.enclosingClass.name}.${callee.name}(${args.joinToString()})"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}

data class EtsPtrCallExpr(
    val ptr: EtsLocal,
    override val callee: EtsMethodSignature,
    override val args: List<EtsLocal>,
    override val type: EtsType,
    val receiver: EtsLocal? = null,
) : EtsCallExpr {
    override fun toString(): String {
        return "ptr_call ${ptr}(${args.joinToString()})"
    }

    override fun <R> accept(visitor: EtsExpr.Visitor<R>): R {
        return visitor.visit(this)
    }
}
